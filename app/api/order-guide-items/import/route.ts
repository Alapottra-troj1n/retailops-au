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
        }

        const supabase   = await createClient();
        const sheetNames = workbook.SheetNames;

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
            const rows    = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
            const catName = categoryNameOverride || sheetName.trim();
            const errors: { row: number; error: string }[] = [];
            let created = 0;
            let skipped = 0;

            if (rows.length === 0) {
                if (results[catName]) {
                    results[catName].errors.push({ row: 1, error: 'Sheet is empty' });
                } else {
                    results[catName] = {
                        successCount: 0,
                        errors: [{ row: 1, error: 'Sheet is empty' }]
                    };
                }
                continue;
            }

            // Upsert category (create if not exists)
            const { data: category, error: catError } = await supabase
                .from('OrderCategory')
                .upsert(
                    {
                        business_id:   authUser.business_id,
                        category_name: catName,
                        is_active:     true,
                    },
                    { onConflict: 'business_id,category_name', ignoreDuplicates: false }
                )
                .select('category_id')
                .single();

            if (catError || !category) {
                if (results[catName]) {
                    results[catName].errors.push({ row: 1, error: `Failed to create category: ${catError?.message}` });
                } else {
                    results[catName] = {
                        successCount: 0,
                        errors: [{ row: 1, error: `Failed to create category: ${catError?.message}` }]
                    };
                }
                totalSkipped += rows.length;
                totalErrors += 1;
                continue;
            }

            const categoryId = category.category_id;

            for (let i = 0; i < rows.length; i++) {
                const row     = rows[i];
                const rowNum  = i + 2; // row 1 = header

                const productName = getRowValue(row, ['product_name', 'product name', 'product']);
                const unit        = getRowValue(row, ['unit']) || 'box';
                const minQty      = getRowNumericValue(row, ['min_stock_qty', 'min stock qty', 'min_qty', 'min qty']);
                const maxQty      = getRowNumericValue(row, ['max_stock_qty', 'max stock qty', 'max_qty', 'max qty']);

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
                const supplierName = getRowValue(row, ['supplier', 'supplier name', 'supplier_name']);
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

                // Check if the item already exists to avoid using onConflict which requires a unique constraint
                const { data: existingItem } = await supabase
                    .from('OrderGuideItem')
                    .select('item_id')
                    .eq('business_id', authUser.business_id)
                    .eq('category_id', categoryId)
                    .eq('product_name', productName)
                    .maybeSingle();

                let dbOp;
                const payload = {
                    business_id:          authUser.business_id,
                    category_id:          categoryId,
                    supplier_id:          supplierId,
                    product_name:         productName,
                    min_stock_qty:        minQty!,
                    max_stock_qty:        maxQty!,
                    default_order_qty:    getRowNumericValue(row, ['default_order_qty', 'default order qty', 'default_qty', 'default qty', 'default order']),
                    unit,
                    ordering_method:      getRowValue(row, ['ordering_method', 'ordering method', 'method']) || null,
                    ordering_instruction: getRowValue(row, ['ordering_instruction', 'ordering instruction', 'instruction', 'instructions']) || null,
                    comment:              getRowValue(row, ['comment', 'comments', 'notes', 'note']) || null,
                    is_active:            isActive,
                    sort_order:           i,
                };

                if (existingItem) {
                    dbOp = supabase
                        .from('OrderGuideItem')
                        .update(payload)
                        .eq('item_id', existingItem.item_id);
                } else {
                    dbOp = supabase
                        .from('OrderGuideItem')
                        .insert(payload);
                }

                const { error: dbError } = await dbOp;

                if (dbError) {
                    errors.push({ row: rowNum, error: dbError.message });
                    skipped++;
                } else {
                    created++;
                }
            }

            if (results[catName]) {
                results[catName].successCount += created;
                results[catName].errors = [...results[catName].errors, ...errors];
            } else {
                results[catName] = {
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
