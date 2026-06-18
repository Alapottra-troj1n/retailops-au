import { createAdminClient } from './lib/supabase/admin';

async function checkSuppliers() {
  const supabase = createAdminClient();
  const { data: suppliers, error } = await supabase
    .from('OrderSupplier')
    .select('supplier_id, business_id, supplier_name, is_active');
  
  if (error) {
    console.error('Error fetching suppliers:', error);
  } else {
    console.log('Suppliers in database count:', suppliers?.length);
    console.log('Suppliers in database:', suppliers);
  }
}

checkSuppliers();
