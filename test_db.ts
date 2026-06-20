import { createAdminClient } from './lib/supabase/admin';
import * as fs from 'fs';
import * as path from 'path';

// Load env vars
try {
  const envPath = path.join(process.cwd(), '.env.local');
  const envContent = fs.readFileSync(envPath, 'utf8');
  envContent.split('\n').forEach(line => {
    const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
    if (match) {
      const key = match[1];
      let value = match[2] || '';
      if (value.startsWith('"') && value.endsWith('"')) {
        value = value.substring(1, value.length - 1);
      }
      process.env[key] = value.trim();
    }
  });
} catch (e) {
  console.log('No .env.local found', e);
}

async function testConnection() {
  console.log('Testing Supabase connection with Admin Client...');
  try {
    const supabase = createAdminClient();
    
    // Check all employees to see statuses and business_ids
    const { data: employees, error: empError } = await supabase
      .from('Employee')
      .select('employee_id, first_name, last_name, status, business_id');
    
    if (empError) {
      console.error('Error fetching employees:', empError);
    } else {
      console.log('Employees found:', employees?.length);
      console.log('Sample employees:', employees?.slice(0, 5));
      
      const activeCount = employees?.filter(e => e.status === 'active').length;
      console.log('Active count (manual filter):', activeCount);
    }

    // Check User table
    const { data: users, error: userError } = await supabase
      .from('User')
      .select('*');
    
    if (userError) {
      console.error('Error fetching users:', userError);
    } else {
      console.log('Users found:', users?.length);
      console.log('Sample users:', users?.map(u => ({ user_id: u.user_id, role: u.role, business_id: u.business_id })));
    }

    // Check Roster table for Beaver labs
    const { data: rosters, error: rosterError } = await supabase
      .from('Roster')
      .select('roster_id, business_id, status, start_date, end_date')
      .eq('business_id', '9dc6e37e-d2b4-4910-9ad8-ee50c74b3ddb');
    
    if (rosterError) {
      console.error('Error fetching rosters:', rosterError);
    } else {
      console.log('Rosters found for Beaver labs:', rosters?.length);
      console.log('Sample rosters:', rosters);
    }

    // Check ChecklistTemplate table for Beaver labs
    const { data: templates, error: templateError } = await supabase
      .from('ChecklistTemplate')
      .select('*')
      .eq('business_id', '9dc6e37e-d2b4-4910-9ad8-ee50c74b3ddb');
    
    if (templateError) {
      console.error('Error fetching templates:', templateError);
    } else {
      console.log('Templates found for Beaver labs:', templates?.length);
      console.log('Sample templates:', templates?.slice(0, 3));
    }

  } catch (err) {
    console.error('Unexpected error:', err);
  }
}

testConnection();
