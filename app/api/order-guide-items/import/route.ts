import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import * as XLSX from 'xlsx';

/**
 * POST /api/order-guide-items/import
 *
 * Accepts either:
 *   A) A multipart form with an .xlsx file (field: "file")
 *   B) A JSON body with { google_sheets_url: string }
 *      → Fetches the public sheet as xlsx via Google export URL
 *
 * Each spreadsheet TAB is treated as a product category.
 * Required columns per tab: product_name, min_stock_qty, max_stock_qty, unit
 * Optional: default_order_qty, supplier_name, order_days, ordering_method,
 *           ordering_instruction, comment, is_active
 *
 * Access: Owner, Manager
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('order_guide', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const contentType = request.headers.get('content-type') ?? '';
        let workbook: XLSX.WorkBook;
        let categoryNameOverride: string | null = null;
        let targetCategoryId: string | null = null;
        let existingCategoryStrategy = 'merge';
        let categoryMapping: Record<string, string> = {};
        let isPreview = false;

        // ── A: xlsx file upload ─────────────────────────────────
        if (contentType.includes('multipart/form-data')) {
            const formData = await request.formData();
            const file = formData.get('file') as File | null;
            if (!file) return errorResponse('No file provided', 400);
            if (!file.name.endsWith('.xlsx') && !file.name.endsWith('.xls')) {
                return errorResponse('Only .xlsx or .xls files are supported', 400);
            }
            const buffer = await file.arrayBuffer();
            workbook = XLSX.read(buffer, { type: 'buffer' });

            targetCategoryId = (formData.get('target_category_id') as string) || null;
            existingCategoryStrategy = (formData.get('existing_category_strategy') as string) || 'merge';

            const mappingStr = formData.get('category_mapping') as string | null;
            if (mappingStr) {
                categoryMapping = JSON.parse(mappingStr);
            }
            isPreview = formData.get('preview') === 'true';

            // Override category name with the clean filename without extension
            categoryNameOverride = file.name
                .replace(/\.(xlsx|xls)$/i, '')
                .replace(/[\s_-]+/g, ' ')
                .trim();

            const customNamesStr = formData.get('category_custom_names') as string | null;
            let categoryCustomNames: Record<string, string> = {};
            if (customNamesStr) {
                try { categoryCustomNames = JSON.parse(customNamesStr); } catch {}
            }
            (request as any)._categoryCustomNames = categoryCustomNames;
        }
        // ── B: Google Sheets public URL ─────────────────────────
        else {
            const body = await request.json();
            if (!body.google_sheets_url) {
                return errorResponse('Provide a file upload or google_sheets_url', 400);
            }

            // Convert share URL to xlsx export URL
            const exportResult = toGoogleSheetsExportUrl(body.google_sheets_url);
            if (!exportResult) {
                return errorResponse(
                    'Invalid Google Sheets URL. Make sure the sheet is shared publicly.',
                    400
                );
            }
            const { exportUrl, gid: googleGid } = exportResult;

            const res = await fetch(exportUrl);
            if (!res.ok) {
                return errorResponse(
                    'Could not fetch the Google Sheet. Make sure it is shared as "Anyone with the link can view".',
                    400
                );
            }
            const buffer = await res.arrayBuffer();
            workbook = XLSX.read(buffer, { type: 'buffer' });

            targetCategoryId = body.target_category_id || null;
            existingCategoryStrategy = body.existing_category_strategy || 'merge';

            if (body.category_mapping) {
                categoryMapping = body.category_mapping;
            }
            isPreview = body.preview === true;

            // For Google Sheets, categoryNameOverride stays null — always use the actual tab name.
            // If the tab is still generic (Sheet1 etc.), we'll fall back to workbook.Props.Title below.
            categoryNameOverride = null;

            // Support optional user-provided names from the frontend
            const categoryCustomNamesFromBody = body.category_custom_names || {};
            (request as any)._categoryCustomNames = categoryCustomNamesFromBody;
        }

        const supabase   = await createClient();
        const sheetNames = workbook.SheetNames;
        console.log('[Import] workbook.Props:', workbook.Props);
        console.log('[Import] workbook.SheetNames:', sheetNames);

        if (isPreview) {
            const previewSheets = [];
            for (const sheetName of sheetNames) {
                const sheet = workbook.Sheets[sheetName];
                const headerRowIndex = findHeaderRowIndex(sheet);
                const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { range: headerRowIndex, defval: '' });
                
            // Resolve category name:
            // 1. User-provided custom name (from the mapping dialog) takes highest priority
            // 2. If tab name is generic (Sheet1/Sheet2), fall back to the spreadsheet document title
            // 3. For file uploads with a generic tab, use the filename
            const categoryCustomNames: Record<string, string> = (request as any)._categoryCustomNames || {};
            let catName = categoryCustomNames[sheetName]?.trim() || sheetName.trim();
            const isGenericSheet = /^sheet\d*$/i.test(catName);
            if (isGenericSheet) {
                if (categoryNameOverride && sheetNames.length === 1) {
                    // File upload: use the filename as the category name
                    catName = categoryNameOverride;
                } else if (workbook.Props?.Title && workbook.Props.Title.trim()) {
                    // Google Sheets: use the spreadsheet document title
                    catName = workbook.Props.Title.trim();
                }
            }
                
                // Count valid rows
                let validCount = 0;
                for (let i = 0; i < rows.length; i++) {
                    const row = rows[i];
                    const hasAnyData = Object.values(row).some(val => val !== null && val !== undefined && String(val).trim() !== '');
                    if (hasAnyData) {
                        validCount++;
                    }
                }
                
                if (validCount > 0) {
                    previewSheets.push({
                        name: catName,
                        originalSheetName: sheetName,  // always send the real workbook tab name for backend lookup
                        rowCount: validCount
                    });
                }
            }

            return successResponse({
                preview: true,
                sheets: previewSheets
            });
        }

        // Verify target category if specified
        let targetCategoryName: string | null = null;
        if (targetCategoryId) {
            const { data: targetCat, error: targetCatErr } = await supabase
                .from('OrderCategory')
                .select('category_name, business_id')
                .eq('category_id', targetCategoryId)
                .maybeSingle();

            if (targetCatErr || !targetCat) {
                return errorResponse('Target category not found', 404);
            }
            if (targetCat.business_id !== authUser.business_id) {
                return errorResponse('Unauthorized to import to this category', 403);
            }
            targetCategoryName = targetCat.category_name;
        }

        // Fetch all suppliers for this business once to perform robust in-memory matching
        const { data: allSuppliers } = await supabase
            .from('OrderSupplier')
            .select('supplier_id, supplier_name')
            .eq('business_id', authUser.business_id);

        // Fetch all existing items in OrderGuideItem for this business in bulk
        const { data: allExistingItems } = await supabase
            .from('OrderGuideItem')
            .select('item_id, category_id, product_name')
            .eq('business_id', authUser.business_id);

        const existingItemsMap = new Map<string, string>();
        if (allExistingItems) {
            for (const item of allExistingItems) {
                const key = `${item.category_id}:${(item.product_name || '').toLowerCase().trim()}`;
                existingItemsMap.set(key, item.item_id);
            }
        }

        const results: Record<string, { successCount: number; errors: { row: number; error: string }[] }> = {};
        let totalCreated = 0;
        let totalSkipped = 0;
        let totalErrors = 0;

        for (const sheetName of sheetNames) {
            const sheet   = workbook.Sheets[sheetName];
            const headerRowIndex = findHeaderRowIndex(sheet);
            const rows    = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { range: headerRowIndex, defval: '' });
            
            // Resolve category name (same priority order as preview):
            // 1. User-provided custom name from the mapping dialog
            // 2. If tab name is generic (Sheet1/Sheet2), use the spreadsheet document title
            // 3. For file uploads with a generic tab name, use the filename
            const mainCategoryCustomNames: Record<string, string> = (request as any)._categoryCustomNames || {};
            let catName = mainCategoryCustomNames[sheetName]?.trim() || sheetName.trim();
            const isGenericSheet = /^sheet\d*$/i.test(catName);
            if (isGenericSheet) {
                if (categoryNameOverride && sheetNames.length === 1) {
                    catName = categoryNameOverride;
                } else if (workbook.Props?.Title && workbook.Props.Title.trim()) {
                    catName = workbook.Props.Title.trim();
                }
            }

            const errors: { row: number; error: string }[] = [];
            let created = 0;
            let skipped = 0;

            let resolvedCategoryId = targetCategoryId;
            let actualCatName = catName;

            if (rows.length === 0) {
                const reportName = targetCategoryName || catName;
                if (results[reportName]) {
                    results[reportName].errors.push({ row: 1, error: 'Sheet is empty' });
                } else {
                    results[reportName] = {
                        successCount: 0,
                        errors: [{ row: 1, error: 'Sheet is empty' }]
                    };
                }
                continue;
            }

            // We will parse all rows first to collect payloads
            const validRowPayloads: any[] = [];
            
            for (let i = 0; i < rows.length; i++) {
                const row     = rows[i];
                const rowNum  = i + 2 + headerRowIndex; // row 1 = header + headerRowIndex offset

                // Check if the row is completely empty first to avoid raising validation errors for blank spreadsheet lines
                const hasAnyData = Object.values(row).some(val => val !== null && val !== undefined && String(val).trim() !== '');
                if (!hasAnyData) {
                    // Skip completely empty row silently without counting as error
                    continue;
                }

                const productName = getRowValue(row, ['product_name', 'product name', 'product', 'item', 'item name', 'name', 'title']);
                const unit        = getRowValue(row, ['unit', 'units', 'uom', 'pack', 'package']) || 'box';
                const minQty      = getRowNumericValue(row, ['min_stock_qty', 'min stock qty', 'min_qty', 'min qty', 'minstock', 'min', 'minimum']);
                const maxQty      = getRowNumericValue(row, ['max_stock_qty', 'max stock qty', 'max_qty', 'max qty', 'maxstock', 'max', 'maximum']);

                // Validate required fields
                const rowErrors: string[] = [];

                if (!productName)         rowErrors.push('product_name is required');
                if (!unit)                rowErrors.push('unit is required');
                if (minQty === null)      rowErrors.push('min_stock_qty is required');
                if (maxQty === null)      rowErrors.push('max_stock_qty is required');
                if (maxQty !== null && minQty !== null && maxQty < minQty) {
                    rowErrors.push('max_stock_qty must be >= min_stock_qty');
                }

                if (rowErrors.length > 0) {
                    errors.push({ row: rowNum, error: rowErrors.join(', ') });
                    skipped++;
                    continue;
                }

                // Resolve optional supplier by name in-memory (robust to trailing/leading spaces in both sides)
                let supplierId: string | null = null;
                const supplierName = getRowValue(row, ['supplier', 'supplier name', 'supplier_name', 'vendor']);
                if (supplierName && allSuppliers) {
                    const normalizedSearch = supplierName.toLowerCase().trim();
                    const foundSupplier = allSuppliers.find((s: any) => {
                        const normalizedDbName = (s.supplier_name || '').toLowerCase().trim();
                        return normalizedDbName === normalizedSearch;
                    });
                    
                    if (foundSupplier) {
                        supplierId = foundSupplier.supplier_id;
                    } else {
                        // Supplier doesn't exist in the database, create it automatically!
                        const { data: newSupplier, error: insertError } = await supabase
                            .from('OrderSupplier')
                            .insert({
                                business_id:   authUser.business_id,
                                supplier_name: supplierName,
                                is_active:     true,
                            })
                            .select('supplier_id, supplier_name')
                            .single();

                        if (!insertError && newSupplier) {
                            supplierId = newSupplier.supplier_id;
                            // Cache it in-memory so subsequent rows with the same supplier resolve instantly without duplicates
                            allSuppliers.push({
                                supplier_id:   newSupplier.supplier_id,
                                supplier_name: newSupplier.supplier_name,
                            });
                        } else {
                            console.error('[order-guide-items/import POST] Failed to auto-create supplier:', insertError?.message);
                        }
                    }
                }

                const isActiveRaw = getRowValue(row, ['is_active', 'active', 'enabled']) || 'true';
                const isActive    = isActiveRaw.toLowerCase() !== 'false' && isActiveRaw.toLowerCase() !== 'no' && isActiveRaw.toLowerCase() !== '0';

                const productCode = getRowValue(row, ['product_code', 'product code', 'code', 'product_id', 'product id', 'sku', 'item code', 'item_code']) || null;
                const priorityRaw = getRowValue(row, ['is_priority', 'is priority', 'priority', 'best_seller', 'best seller', 'bestseller']);
                const isPriority = priorityRaw.toLowerCase() === 'true' || priorityRaw.toLowerCase() === 'yes' || priorityRaw.toLowerCase() === '1';

                validRowPayloads.push({
                    product_name: productName,
                    rowNum: rowNum,
                    payload: {
                        business_id:          authUser.business_id,
                        supplier_id:          supplierId,
                        product_name:         productName,
                        product_code:         productCode,
                        is_priority:          isPriority,
                        min_stock_qty:        minQty!,
                        max_stock_qty:        maxQty!,
                        default_order_qty:    getRowNumericValue(row, ['default_order_qty', 'default order qty', 'default_qty', 'default qty', 'default order', 'suggested_qty', 'suggested qty', 'suggested']),
                        unit,
                        ordering_method:      getRowValue(row, ['ordering_method', 'ordering method', 'method']) || null,
                        ordering_instruction: getRowValue(row, ['ordering_instruction', 'ordering instruction', 'instruction', 'instructions']) || null,
                        comment:              getRowValue(row, ['comment', 'comments', 'notes', 'note']) || null,
                        is_active:            isActive,
                        sort_order:           i,
                    }
                });
            }

            // If there are no valid rows and no errors (e.g. all rows were completely empty),
            // we just skip the sheet entirely without creating any category or reporting errors.
            if (validRowPayloads.length === 0 && errors.length === 0) {
                continue;
            }

            // Resolve category using mapping
            if (categoryMapping && categoryMapping[catName]) {
                const mapVal = categoryMapping[catName];
                if (mapVal !== 'new') {
                    resolvedCategoryId = mapVal;
                }
            }

            // Create/Upsert Category only if we have at least one valid row
            if (validRowPayloads.length > 0 && !resolvedCategoryId) {
                // If mapping says 'new' or no mapping provided, create new category with sheet name
                const { data: newCat, error: newCatErr } = await supabase
                    .from('OrderCategory')
                    .insert({
                        business_id:      authUser.business_id,
                        category_name:    catName,
                        is_active:        true,
                        responsible_role: 'employee',
                    })
                    .select('category_id')
                    .single();

                if (newCatErr || !newCat) {
                    const errorMsg = `Failed to create category: ${newCatErr?.message}`;
                    if (results[actualCatName]) {
                        results[actualCatName].errors.push({ row: 1, error: errorMsg });
                    } else {
                        results[actualCatName] = {
                            successCount: 0,
                            errors: [{ row: 1, error: errorMsg }]
                        };
                    }
                    totalSkipped += rows.length;
                    totalErrors += 1;
                    continue;
                }
                resolvedCategoryId = newCat.category_id;
            }

            // Insert products
            // Insert/Upsert products in bulk
            if (resolvedCategoryId && validRowPayloads.length > 0) {
                const upsertBatch = [];
                for (const item of validRowPayloads) {
                    const trimmedName = item.product_name.trim();
                    const key = `${resolvedCategoryId}:${trimmedName.toLowerCase()}`;
                    const existingItemId = existingItemsMap.get(key);

                    const finalPayload: any = {
                        ...item.payload,
                        category_id: resolvedCategoryId,
                    };

                    if (existingItemId) {
                        finalPayload.item_id = existingItemId;
                    }

                    upsertBatch.push({
                        rowNum: item.rowNum,
                        payload: finalPayload
                    });
                }

                const batchSize = 100;
                for (let i = 0; i < upsertBatch.length; i += batchSize) {
                    const chunk = upsertBatch.slice(i, i + batchSize);
                    const payloads = chunk.map(c => c.payload);
                    const { error: dbError } = await supabase
                        .from('OrderGuideItem')
                        .upsert(payloads);

                    if (dbError) {
                        // Fallback to one-by-one for this chunk
                        for (const c of chunk) {
                            const { error: singleError } = await supabase
                                .from('OrderGuideItem')
                                .upsert(c.payload);
                            if (singleError) {
                                errors.push({ row: c.rowNum, error: singleError.message });
                                skipped++;
                            } else {
                                created++;
                            }
                        }
                    } else {
                        created += chunk.length;
                    }
                }
            }

            if (results[actualCatName]) {
                results[actualCatName].successCount += created;
                results[actualCatName].errors = [...results[actualCatName].errors, ...errors];
            } else {
                results[actualCatName] = {
                    successCount: created,
                    errors: errors
                };
            }
            totalCreated += created;
            totalSkipped += skipped;
            totalErrors += errors.length;
        }

        const summary = {
            categoriesCount: Object.keys(results).length,
            itemsCount: totalCreated,
            errorsCount: totalErrors
        };

        return successResponse(
            { results, summary },
            `Import complete: ${totalCreated} item(s) imported across ${Object.keys(results).length} category(ies)`
        );
    } catch (err) {
        console.error('[order-guide-items/import POST]', err);
        return errorResponse('Internal server error', 500);
    }
}

// ── Helpers ───────────────────────────────────────────────────

function getRowValue(row: Record<string, unknown>, targetKeys: string[]): string {
    const normalizedTargets = targetKeys.map(k => k.toLowerCase().replace(/[\s_-]/g, ''));
    for (const [key, val] of Object.entries(row)) {
        const normKey = key.toLowerCase().replace(/[\s_-]/g, '');
        if (normalizedTargets.includes(normKey)) {
            return String(val ?? '').trim();
        }
    }
    return '';
}

function getRowNumericValue(row: Record<string, unknown>, targetKeys: string[]): number | null {
    const str = getRowValue(row, targetKeys);
    if (str === '') return null;
    const n = Number(str);
    return isNaN(n) ? null : n;
}

function parseNumeric(val: unknown): number | null {
    if (val === null || val === undefined || val === '') return null;
    const n = Number(val);
    return isNaN(n) ? null : n;
}

function toGoogleSheetsExportUrl(url: string): { exportUrl: string; gid: string | null } | null {
    // Match: https://docs.google.com/spreadsheets/d/{id}/...
    const match = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
    if (!match) return null;
    const sheetId = match[1];

    // Extract gid (specific sheet tab) from the URL if present
    const gidMatch = url.match(/[?&]gid=(\d+)/);
    const gid = gidMatch ? gidMatch[1] : null;

    let exportUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=xlsx`;
    if (gid) {
        exportUrl += `&gid=${gid}`;
    }

    return { exportUrl, gid };
}

function findHeaderRowIndex(sheet: XLSX.WorkSheet): number {
    // Convert sheet to 2D array of rows (header: 1)
    const rangeRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });
    
    // Define aliases for required headers
    const productAliases = ['product_name', 'product name', 'product', 'item', 'item name', 'name', 'title'];
    const minAliases = ['min_stock_qty', 'min stock qty', 'min_qty', 'min qty', 'minstock', 'min', 'minimum'];
    const maxAliases = ['max_stock_qty', 'max stock qty', 'max_qty', 'max qty', 'maxstock', 'max', 'maximum'];
    
    let bestRowIndex = 0;
    let maxMatchCount = 0;
    
    // Scan the first 15 rows to find the one that matches our expected headers the best
    const scanLimit = Math.min(rangeRows.length, 15);
    for (let r = 0; r < scanLimit; r++) {
        const row = rangeRows[r];
        if (!Array.isArray(row)) continue;
        
        let matchCount = 0;
        let hasProduct = false;
        let hasMin = false;
        let hasMax = false;
        
        for (const cell of row) {
            if (cell === null || cell === undefined) continue;
            const normalizedCell = String(cell).toLowerCase().replace(/[\s_-]/g, '');
            if (!normalizedCell) continue;
            
            if (productAliases.some(alias => alias.toLowerCase().replace(/[\s_-]/g, '') === normalizedCell)) {
                hasProduct = true;
                matchCount++;
            }
            if (minAliases.some(alias => alias.toLowerCase().replace(/[\s_-]/g, '') === normalizedCell)) {
                hasMin = true;
                matchCount++;
            }
            if (maxAliases.some(alias => alias.toLowerCase().replace(/[\s_-]/g, '') === normalizedCell)) {
                hasMax = true;
                matchCount++;
            }
        }
        
        // If we found a row that has a product and at least one of min/max,
        // and matches more columns than previous best, update our selection
        if (hasProduct && (hasMin || hasMax) && matchCount > maxMatchCount) {
            maxMatchCount = matchCount;
            bestRowIndex = r;
        }
    }
    
    return bestRowIndex;
}
