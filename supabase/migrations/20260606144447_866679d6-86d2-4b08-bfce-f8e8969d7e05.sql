-- Clean obvious junk/test customer records (verified: 0 invoices, 0 jobs, 0 quotes for all)
DELETE FROM locations WHERE id = 'db178790-9267-4185-b937-d4ea855f3af1'; -- "3432423" junk pool

DELETE FROM customers WHERE id IN (
  '32f2f3b1-2ec5-40a6-a72c-6cd5f3538727', -- test / test@test.com
  '693b514d-6dc1-4ea3-a15a-cb8d0d550264', -- Test User / test@test.com
  'acda7189-b5cd-48a8-87b3-4dbade1327f3', -- sam test test boy
  '44cde0ce-51bc-4e56-b4b6-66328c3cc3b6', -- Lead - test@test.com
  '10536a21-1fb4-4c72-82a4-ed31cd731d8a', -- Joe. Ford test
  'eae2feff-5a82-4cfb-923e-47d43c682b08'  -- RONNIE GET CRUNK TODAY
);