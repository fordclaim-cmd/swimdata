-- Add lead_source to active customers that don't have one, for lead source reports
UPDATE customers SET lead_source = 'Referral' WHERE lead_source IS NULL AND id IN (SELECT id FROM customers WHERE status = 'active' ORDER BY created_at LIMIT 30);
UPDATE customers SET lead_source = 'Google Ads' WHERE lead_source IS NULL AND id IN (SELECT id FROM customers WHERE status = 'active' ORDER BY created_at LIMIT 25 OFFSET 30);
UPDATE customers SET lead_source = 'Website' WHERE lead_source IS NULL AND id IN (SELECT id FROM customers WHERE status = 'active' ORDER BY created_at LIMIT 25 OFFSET 55);
UPDATE customers SET lead_source = 'Facebook' WHERE lead_source IS NULL AND id IN (SELECT id FROM customers WHERE status = 'active' ORDER BY created_at LIMIT 20 OFFSET 80);
UPDATE customers SET lead_source = 'Yelp' WHERE lead_source IS NULL AND id IN (SELECT id FROM customers WHERE status = 'active' ORDER BY created_at LIMIT 15 OFFSET 100);
UPDATE customers SET lead_source = 'Thumbtack' WHERE lead_source IS NULL AND id IN (SELECT id FROM customers WHERE status = 'active' ORDER BY created_at LIMIT 15 OFFSET 115);
UPDATE customers SET lead_source = 'Nextdoor' WHERE lead_source IS NULL AND id IN (SELECT id FROM customers WHERE status = 'active' ORDER BY created_at LIMIT 15 OFFSET 130);
UPDATE customers SET lead_source = 'Walk-in' WHERE lead_source IS NULL AND id IN (SELECT id FROM customers WHERE status = 'active' ORDER BY created_at LIMIT 15 OFFSET 145);

-- Set some customers as leads with pipeline statuses
UPDATE customers SET status = 'lead', lead_pipeline_status = 'lead' WHERE id = 'a33c50b3-15d6-4d4f-8d67-ea0bc76079c8';
UPDATE customers SET status = 'lead', lead_pipeline_status = 'contacted', lead_source = 'Google Ads' WHERE id = 'ec30b2e7-d6c0-4051-acd4-dd5532abde20';
UPDATE customers SET status = 'lead', lead_pipeline_status = 'qualified', lead_source = 'Facebook' WHERE id = '85d7da59-b179-4e2c-bf2f-2b7015da4423';
UPDATE customers SET status = 'lead', lead_pipeline_status = 'proposal_sent', lead_source = 'Yelp' WHERE id = 'ffe55a3a-a1ae-46c1-815c-ff1e588b5d4f';