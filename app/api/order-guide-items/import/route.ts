import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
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
        const authUser = await requireRole('owner', 'manager');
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
        }
        // ── B: Google Sheets public URL ─────────────────────────
        else {
            const body = await request.json();
            if (!body.google_sheets_url) {
                return errorResponse('Provide a file upload or google_sheets_url', 400);
            }

            // Convert share URL to xlsx export URL
            const exportUrl = toGoogleSheetsExportUrl(body.google_sheets_url);
            if (!exportUrl) {
                return errorResponse(
                    'Invalid Google Sheets URL. Make sure the sheet is shared publicly.',
                    400
                );
            }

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
        }

        const supabase   = await createClient();
        const sheetNames = workbook.SheetNames;

        if (isPreview) {
            const previewSheets = [];
            for (const sheetName of sheetNames) {
                const sheet = workbook.Sheets[sheetName];
                const headerRowIndex = findHeaderRowIndex(sheet);
                const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { range: headerRowIndex, defval: '' });
                
                // Resolve category name
                let catName = sheetName.trim();
                const isGenericSheet = /^sheet\d*$/i.test(catName);
                if (isGenericSheet && categoryNameOverride && sheetNames.length === 1) {
                    catName = categoryNameOverride;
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

        const results: Record<string, { successCount: number; errors: { row: number; error: string }[] }> = {};
        let totalCreated = 0;
        let totalSkipped = 0;
        let totalErrors = 0;

        for (const sheetName of sheetNames) {
            const sheet   = workbook.Sheets[sheetName];
            const headerRowIndex = findHeaderRowIndex(sheet);
            const rows    = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { range: headerRowIndex, defval: '' });
            
            // Resolve category name
            let catName = sheetName.trim();
            const isGenericSheet = /^sheet\d*$/i.test(catName);
            if (isGenericSheet && categoryNameOverride && sheetNames.length === 1) {
                catName = categoryNameOverride;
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
                // Let's check if it already exists to prevent duplicate category names
                const { data: existingCat } = await supabase
                    .from('OrderCategory')
                    .select('category_id')
                    .eq('business_id', authUser.business_id)
                    .eq('category_name', catName)
                    .maybeSingle();

                if (existingCat) {
                    resolvedCategoryId = existingCat.category_id;
                } else {
                    const { data: newCat, error: newCatErr } = await supabase
                        .from('OrderCategory')
                        .insert({
                            business_id:   authUser.business_id,
                            category_name: catName,
                            is_active:     true,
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
            }

            // Insert products
            if (resolvedCategoryId) {
                for (const item of validRowPayloads) {
                    const trimmedName = item.product_name.trim();
                    const { data: existingItem } = await supabase
                        .from('OrderGuideItem')
                        .select('item_id')
                        .eq('business_id', authUser.business_id)
                        .eq('category_id', resolvedCategoryId)
                        .ilike('product_name', trimmedName)
                        .maybeSingle();

                    if (existingItem) {
                        // Product already exists, do not duplicate or update it - skip it!
                        skipped++;
                        continue;
                    }

                    const finalPayload = {
                        ...item.payload,
                        category_id: resolvedCategoryId,
                    };

                    const { error: dbError } = await supabase
                        .from('OrderGuideItem')
                        .insert(finalPayload);

                    if (dbError) {
                        errors.push({ row: item.rowNum, error: dbError.message });
                        skipped++;
                    } else {
                        created++;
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

function toGoogleSheetsExportUrl(url: string): string | null {
    // Match: https://docs.google.com/spreadsheets/d/{id}/...
    const match = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
    if (!match) return null;
    const sheetId = match[1];
    return `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=xlsx`;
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
