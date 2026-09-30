-- ============================================================================
-- 043b — Order history survives a category delete (ROSTER_AUDIT.md 9.14)
-- ============================================================================
--
-- APPLIED to production on 2026-09-28, after the new code was deployed
-- (PR #155). Kept here so the repository matches the database.
--
-- OrderReport.category_id was ON DELETE CASCADE: deleting an order category
-- silently deleted every confirmed order report for it. The app now archives a
-- category that has history instead of deleting it; this makes the database
-- refuse such a delete as a backstop.
--
-- NO ACTION rather than the RESTRICT sketched in 043: NO ACTION is checked at
-- the end of the statement, so deleting a whole business (which removes its
-- categories and reports together through their business_id cascades) still
-- works. RESTRICT is checked row by row and could block that.
--
-- Tested before applying (rolled back): a single category with reports is
-- refused; a category removed together with its reports is allowed.
--
-- It had to wait for the deploy: the old code deleted a category's products
-- first and the category last, so under this rule it would have failed half-way
-- and left a category with no products.
--
-- Rollback:
--   ALTER TABLE "OrderReport" DROP CONSTRAINT "OrderReport_category_id_fkey";
--   ALTER TABLE "OrderReport" ADD CONSTRAINT "OrderReport_category_id_fkey"
--       FOREIGN KEY (category_id) REFERENCES "OrderCategory"(category_id) ON DELETE CASCADE;
-- ============================================================================

ALTER TABLE "OrderReport" DROP CONSTRAINT "OrderReport_category_id_fkey";
ALTER TABLE "OrderReport" ADD CONSTRAINT "OrderReport_category_id_fkey"
    FOREIGN KEY (category_id) REFERENCES "OrderCategory"(category_id) ON DELETE NO ACTION;
