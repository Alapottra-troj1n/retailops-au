import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';

const supabase = createClient(supabaseUrl, supabaseKey);

async function run() {
    const { data, error } = await supabase.from('Employee').select('employee_id, User(role)').limit(1);
    console.log("User(role):", JSON.stringify({data, error}, null, 2));

    const { data: d2, error: e2 } = await supabase.from('Employee').select('employee_id, User:user_id(role)').limit(1);
    console.log("User:user_id(role):", JSON.stringify({data: d2, error: e2}, null, 2));
}

run();
