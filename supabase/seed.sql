-- ============================================================================
-- BSS Solar - Local demo seed
-- Runs automatically on `supabase start` (first time) and `supabase db reset`.
--
-- Demo credentials (password for all staff: Coord@12345 / Admin@12345):
--   SuperAdmin   -> super@bsssolar.test   (BSS SuperAdmin)  Super@12345
--   Engineer     -> engineer@bsssolar.test (Anil Kumar)     Engineer@12345
--   Engineer     -> vineeth@bsssolar.test  (Vineeth Nair)   Engineer@12345
--   Supervisor   -> supervisor@bsssolar.test (Shyam Prakash) Supervisor@12345
--   Coordinator + Service Engineer -> faisal@bsssolar.test (Faisal Hameed)
--                                     Faisal@12345
--   Admin        -> admin@bsssolar.test
--   Coordinator  -> coord@bsssolar.test   (Rahul Menon)
--   Coordinator  -> priya@bsssolar.test   (Priya Suresh)
--   Coordinator  -> arun@bsssolar.test    (Arun Krishnan)
--   Coordinator  -> sneha@bsssolar.test    (Sneha Das)
--
-- Demo sales added with the shared-coordinators release (2026-10-22):
--   Harikrishnan Nair  -> shared by Rahul (first) + Priya, different incentives
--   Sreedevi Amma      -> custom plan "Inverter + panel" (Arun), one Handover step
--   Thomas Kurian      -> cancelled project (Sneha)
--   Ibrahim Kutty      -> refunded project (Priya)
--
-- Demo sales added with the ledger-adjustments release (2026-11-04):
--   Gopinathan Pillai  -> commissioned (Rahul); collected ₹10,000 too much and
--                         refunded it; advance with method, date and reference;
--                         incentive ₹6,000 agreed, paid ₹4,000 in two instalments
--   Sathyan Nambiar    -> commissioned (Priya); ₹800 short at handover, written
--                         off; KSEB fees paid by the office; incentive settled
--
-- Team-feedback release (2026-12-17):
--   Supervisor Shyam Prakash runs the service desk (every ticket).
--   Commissioned solar plants carry (fake) panel and inverter brands.
--   Work orders carry their KSEB feasibility date (copied from their projects
--   by trigger); two pending sales have one too, so their 30-day clock shows.
--   Invoices & certificates: Gopinathan and Sathyan were handed theirs; Latha
--   Krishnan is commissioned and paid in full, so hers are ready to hand over.
--
-- Multiple roles (2026-12-18):
--   Faisal Hameed holds two roles, coordinator and service engineer, and is
--   seeded working as a coordinator (he switches from the header). As a
--   coordinator he owns Noushad Ali's sale; as an engineer he holds the
--   scheduled ticket BSS-2606-1005 on Deepa Pillai's plant (Arun's client).
--   Everyone else holds the one role they work in.
--
-- Service-only plants (2026-12-18): plants BSS services but did not install.
--   Babu Raj (Pattom)     -> consumer no. typed with spaces and a dash
--                            ("11456 7890-1234"), another installer, brands on
--                            record; a completed visit (Anil) and an open
--                            complaint nobody has been sent to yet.
--   Mohammed Rafi (Kannur) -> phone only, a Google Maps pin, installed by BSS
--                            before the app, NO brands on record yet; a
--                            completed visit (Vineeth) and a scheduled one for
--                            Anil (who can add the missing brands).
--   Sathyan Nambiar's BSS plant has two past visits (Vineeth, then Anil), so a
--   ticket there shows its previous visits.
--   Anand Kumar's and George Varghese's sales carry a map pin (location_url).
--
-- NOTE: For local development only. Never run this against production.
-- ============================================================================

-- Fixed UUIDs
-- admin       : 00000000-0000-0000-0000-000000000001
-- coord rahul : 00000000-0000-0000-0000-000000000002
-- coord priya : 00000000-0000-0000-0000-000000000003
-- coord arun  : 00000000-0000-0000-0000-000000000004
-- coord sneha : 00000000-0000-0000-0000-000000000005
-- superadmin  : 00000000-0000-0000-0000-000000000006
-- engineer anil    : 00000000-0000-0000-0000-000000000007
-- engineer vineeth : 00000000-0000-0000-0000-000000000008
-- supervisor shyam : 00000000-0000-0000-0000-000000000009
-- coordinator + engineer faisal : 00000000-0000-0000-0000-000000000010
-- work orders 1..14 / projects 1..9 / tickets 1..4: the original demo set;
-- work orders 15..18 / projects 10..13: the 2026-10-22 additions (see below);
-- work orders 19..20 / projects 14..15: the 2026-11-04 additions;
-- work order 21 / project 16 / ticket 5: the 2026-12-18 additions (Faisal).
-- service-only plants 1..2 (40000000-…) / tickets 6..11: the 2026-12-18
-- service additions.

-- ---------- Auth users ----------
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
  created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token
) values
  (
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-0000-0000-000000000001',
    'authenticated', 'authenticated',
    'admin@bsssolar.test',
    crypt('Admin@12345', gen_salt('bf')),
    now(),
    '{"provider":"email","providers":["email"]}',
    '{"full_name":"BSS Admin"}',
    now(), now(), '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-0000-0000-000000000002',
    'authenticated', 'authenticated',
    'coord@bsssolar.test',
    crypt('Coord@12345', gen_salt('bf')),
    now(),
    '{"provider":"email","providers":["email"]}',
    '{"full_name":"Rahul Menon"}',
    now(), now(), '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-0000-0000-000000000003',
    'authenticated', 'authenticated',
    'priya@bsssolar.test',
    crypt('Coord@12345', gen_salt('bf')),
    now(),
    '{"provider":"email","providers":["email"]}',
    '{"full_name":"Priya Suresh"}',
    now(), now(), '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-0000-0000-000000000004',
    'authenticated', 'authenticated',
    'arun@bsssolar.test',
    crypt('Coord@12345', gen_salt('bf')),
    now(),
    '{"provider":"email","providers":["email"]}',
    '{"full_name":"Arun Krishnan"}',
    now(), now(), '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-0000-0000-000000000005',
    'authenticated', 'authenticated',
    'sneha@bsssolar.test',
    crypt('Coord@12345', gen_salt('bf')),
    now(),
    '{"provider":"email","providers":["email"]}',
    '{"full_name":"Sneha Das"}',
    now(), now(), '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-0000-0000-000000000006',
    'authenticated', 'authenticated',
    'super@bsssolar.test',
    crypt('Super@12345', gen_salt('bf')),
    now(),
    '{"provider":"email","providers":["email"]}',
    '{"full_name":"BSS SuperAdmin"}',
    now(), now(), '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-0000-0000-000000000007',
    'authenticated', 'authenticated',
    'engineer@bsssolar.test',
    crypt('Engineer@12345', gen_salt('bf')),
    now(),
    '{"provider":"email","providers":["email"]}',
    '{"full_name":"Anil Kumar"}',
    now(), now(), '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-0000-0000-000000000008',
    'authenticated', 'authenticated',
    'vineeth@bsssolar.test',
    crypt('Engineer@12345', gen_salt('bf')),
    now(),
    '{"provider":"email","providers":["email"]}',
    '{"full_name":"Vineeth Nair"}',
    now(), now(), '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-0000-0000-000000000009',
    'authenticated', 'authenticated',
    'supervisor@bsssolar.test',
    crypt('Supervisor@12345', gen_salt('bf')),
    now(),
    '{"provider":"email","providers":["email"]}',
    '{"full_name":"Shyam Prakash"}',
    now(), now(), '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-0000-0000-000000000010',
    'authenticated', 'authenticated',
    'faisal@bsssolar.test',
    crypt('Faisal@12345', gen_salt('bf')),
    now(),
    '{"provider":"email","providers":["email"]}',
    '{"full_name":"Faisal Hameed"}',
    now(), now(), '', '', '', ''
  );

-- ---------- Auth identities ----------
insert into auth.identities (
  provider_id, user_id, identity_data, provider,
  last_sign_in_at, created_at, updated_at
) values
  (
    '00000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000001',
    '{"sub":"00000000-0000-0000-0000-000000000001","email":"admin@bsssolar.test"}',
    'email', now(), now(), now()
  ),
  (
    '00000000-0000-0000-0000-000000000002',
    '00000000-0000-0000-0000-000000000002',
    '{"sub":"00000000-0000-0000-0000-000000000002","email":"coord@bsssolar.test"}',
    'email', now(), now(), now()
  ),
  (
    '00000000-0000-0000-0000-000000000003',
    '00000000-0000-0000-0000-000000000003',
    '{"sub":"00000000-0000-0000-0000-000000000003","email":"priya@bsssolar.test"}',
    'email', now(), now(), now()
  ),
  (
    '00000000-0000-0000-0000-000000000004',
    '00000000-0000-0000-0000-000000000004',
    '{"sub":"00000000-0000-0000-0000-000000000004","email":"arun@bsssolar.test"}',
    'email', now(), now(), now()
  ),
  (
    '00000000-0000-0000-0000-000000000005',
    '00000000-0000-0000-0000-000000000005',
    '{"sub":"00000000-0000-0000-0000-000000000005","email":"sneha@bsssolar.test"}',
    'email', now(), now(), now()
  ),
  (
    '00000000-0000-0000-0000-000000000006',
    '00000000-0000-0000-0000-000000000006',
    '{"sub":"00000000-0000-0000-0000-000000000006","email":"super@bsssolar.test"}',
    'email', now(), now(), now()
  ),
  (
    '00000000-0000-0000-0000-000000000007',
    '00000000-0000-0000-0000-000000000007',
    '{"sub":"00000000-0000-0000-0000-000000000007","email":"engineer@bsssolar.test"}',
    'email', now(), now(), now()
  ),
  (
    '00000000-0000-0000-0000-000000000008',
    '00000000-0000-0000-0000-000000000008',
    '{"sub":"00000000-0000-0000-0000-000000000008","email":"vineeth@bsssolar.test"}',
    'email', now(), now(), now()
  ),
  (
    '00000000-0000-0000-0000-000000000009',
    '00000000-0000-0000-0000-000000000009',
    '{"sub":"00000000-0000-0000-0000-000000000009","email":"supervisor@bsssolar.test"}',
    'email', now(), now(), now()
  ),
  (
    '00000000-0000-0000-0000-000000000010',
    '00000000-0000-0000-0000-000000000010',
    '{"sub":"00000000-0000-0000-0000-000000000010","email":"faisal@bsssolar.test"}',
    'email', now(), now(), now()
  );

-- ---------- Profiles ----------
-- `roles` are the roles a person holds, `role` the one they work in now.
update public.profiles
  set role = 'admin', roles = '{admin}', phone = '+91 471 2439322'
  where id = '00000000-0000-0000-0000-000000000001';

-- The single SuperAdmin (the only one who may delete an admin; see can_delete()).
update public.profiles
  set role = 'superadmin', roles = '{superadmin}', phone = '+91 471 2439300'
  where id = '00000000-0000-0000-0000-000000000006';

-- Coordinators (a new sign-in is one: role 'coordinator', roles '{coordinator}').
update public.profiles set phone = '+91 98470 10001' where id = '00000000-0000-0000-0000-000000000002';
update public.profiles set phone = '+91 98470 10002' where id = '00000000-0000-0000-0000-000000000003';
update public.profiles set phone = '+91 98470 10003' where id = '00000000-0000-0000-0000-000000000004';
update public.profiles set phone = '+91 98470 10004' where id = '00000000-0000-0000-0000-000000000005';

-- Field service engineers (work the tickets assigned to them).
update public.profiles
  set role = 'service_engineer', roles = '{service_engineer}', phone = '+91 98470 20001'
  where id = '00000000-0000-0000-0000-000000000007';
update public.profiles
  set role = 'service_engineer', roles = '{service_engineer}', phone = '+91 98470 20002'
  where id = '00000000-0000-0000-0000-000000000008';

-- The service desk's supervisor (every ticket; no sales, money or deletes).
update public.profiles
  set role = 'supervisor', roles = '{supervisor}', phone = '+91 98470 20009'
  where id = '00000000-0000-0000-0000-000000000009';

-- Faisal holds two roles. He starts out working as an engineer, so his sale
-- below is accepted for the coordinator role he HOLDS; he is switched to
-- coordinator before his ticket, which is accepted for the engineer role he
-- holds. He ends up working as a coordinator.
update public.profiles
  set role = 'service_engineer', roles = '{coordinator,service_engineer}',
      phone = '+91 98470 10005'
  where id = '00000000-0000-0000-0000-000000000010';

-- ---------- Work Orders ----------
insert into public.work_orders (
  id, coordinator_id, client_name, client_phone, address,
  plant_capacity, advance_amount, total_cost, order_date, status
) values
  -- Rahul
  ('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002',
   'Anand Kumar', '+91 98470 11111', 'Vytilla, Kochi, Kerala',
   '3kW', 20000, 195000, current_date - 30, 'approved'),
  ('10000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000002',
   'Meera Nair', '+91 98470 22222', 'Kowdiar, Thiruvananthapuram, Kerala',
   '5kW', 30000, 310000, current_date - 10, 'pending'),
  ('10000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000002',
   'Joseph Thomas', '+91 98470 33333', 'Thrissur Round, Kerala',
   '8kW', 50000, 480000, current_date - 3, 'pending'),
  ('10000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-000000000002',
   'Vijay Menon', '+91 98470 44444', 'Aluva, Ernakulam, Kerala',
   '5kW', 25000, 285000, current_date - 18, 'approved'),
  ('10000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-000000000002',
   'Mary Jose', '+91 98470 55555', 'Pala, Kottayam, Kerala',
   '5kW', 40000, 320000, current_date - 90, 'approved'),
  -- Priya
  ('10000000-0000-0000-0000-000000000006', '00000000-0000-0000-0000-000000000003',
   'Sajan Mathew', '+91 98470 66666', 'Kakkanad, Kochi, Kerala',
   '3kW', 15000, 175000, current_date - 14, 'approved'),
  ('10000000-0000-0000-0000-000000000007', '00000000-0000-0000-0000-000000000003',
   'Lakshmi Devi', '+91 98470 77777', 'Kazhakootam, Thiruvananthapuram, Kerala',
   '8kW', 60000, 520000, current_date - 22, 'approved'),
  ('10000000-0000-0000-0000-000000000008', '00000000-0000-0000-0000-000000000003',
   'Ramesh Pillai', '+91 98470 88888', 'Attingal, Kerala',
   '2kW', 10000, 125000, current_date - 5, 'pending'),
  -- Arun
  ('10000000-0000-0000-0000-000000000009', '00000000-0000-0000-0000-000000000004',
   'George Varghese', '+91 98470 99999', 'Angamaly, Kerala',
   '5kW', 35000, 295000, current_date - 40, 'approved'),
  ('10000000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-000000000004',
   'Deepa Pillai', '+91 98470 10101', 'Perumbavoor, Kerala',
   '10kW', 80000, 650000, current_date - 55, 'approved'),
  ('10000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000004',
   'Sunil Kumar', '+91 98470 20202', 'Muvattupuzha, Kerala',
   '3kW', 18000, 188000, current_date - 7, 'rejected'),
  -- Sneha
  ('10000000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-000000000005',
   'Rajesh Babu', '+91 98470 30303', 'Neyyattinkara, Kerala',
   '3kW', 22000, 198000, current_date - 48, 'approved'),
  ('10000000-0000-0000-0000-000000000013', '00000000-0000-0000-0000-000000000005',
   'Asha Mohan', '+91 98470 40404', 'Varkala, Kerala',
   '5kW', 28000, 305000, current_date - 12, 'pending'),
  -- Commissioned AND fully collected — the counterpart to Mary Jose below.
  ('10000000-0000-0000-0000-000000000014', '00000000-0000-0000-0000-000000000005',
   'Latha Krishnan', '+91 98470 50505', 'Kollam, Kerala',
   '4kW', 30000, 260000, current_date - 120, 'approved');

-- ---------- Extended work-order details (consumer no., KSEB, financing) ------
update public.work_orders set
  consumer_number = '1156789012345', kseb_section = 'Vytilla',
  financing_type = 'loan', loan_bank_name = 'State Bank of India',
  notes = 'Roof facing south-west; scaffolding needed for the north array.'
  where id = '10000000-0000-0000-0000-000000000001';

update public.work_orders set
  consumer_number = '1156789054321', kseb_section = 'Aluva',
  financing_type = 'loan', loan_bank_name = 'Federal Bank'
  where id = '10000000-0000-0000-0000-000000000004';

-- Mary Jose: plant is COMMISSIONED but ₹1,80,000 is still outstanding.
update public.work_orders set
  consumer_number = '1156789099999', kseb_section = 'Pala',
  financing_type = 'loan', loan_bank_name = 'Canara Bank',
  notes = 'Second instalment pending — customer awaiting subsidy credit.'
  where id = '10000000-0000-0000-0000-000000000005';

-- Latha Krishnan: commissioned and paid in full, in FOUR stages after the advance.
update public.work_orders set
  consumer_number = '1156789077777', kseb_section = 'Kollam',
  financing_type = 'self'
  where id = '10000000-0000-0000-0000-000000000014';

-- George Varghese: self-financed.
update public.work_orders set
  consumer_number = '1156789033333', kseb_section = 'Angamaly',
  financing_type = 'self'
  where id = '10000000-0000-0000-0000-000000000009';

-- A Google Maps pin for two sites (the engineer's "Open location").
update public.work_orders set location_url = 'https://maps.google.com/?q=9.9673,76.3183'
  where id = '10000000-0000-0000-0000-000000000001';
update public.work_orders set location_url = 'https://maps.google.com/?q=10.1960,76.3860'
  where id = '10000000-0000-0000-0000-000000000009';

-- ---------- Payments ledger (collections after the booking advance) ----------
insert into public.payments (
  work_order_id, amount, paid_on, method, purpose, reference, recorded_by
) values
  ('10000000-0000-0000-0000-000000000001', 80000, current_date - 20,
   'loan_disbursement', 'contract', 'SBI-DISB-4471', '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-000000000004', 120000, current_date - 12,
   'loan_disbursement', 'contract', 'FED-77120', '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-000000000005', 100000, current_date - 70,
   'cheque', 'contract', 'CHQ 004512', '00000000-0000-0000-0000-000000000001'),
  -- Latha: advance 30,000 + 80,000 + 50,000 + 60,000 + 40,000 = 2,60,000 (paid in full)
  ('10000000-0000-0000-0000-000000000014', 80000, current_date - 100,
   'bank_transfer', 'contract', 'UTR 2209874411', '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-000000000014', 50000, current_date - 80,
   'upi', 'contract', 'UPI 6611029934', '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-000000000014', 60000, current_date - 60,
   'cheque', 'contract', 'CHQ 000981', '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-000000000014', 40000, current_date - 45,
   'cash', 'contract', null, '00000000-0000-0000-0000-000000000001'),
  -- KSEB charges collected through BSS (4 kW: 4,720 registration incl. GST + 1,000 feasibility)
  ('10000000-0000-0000-0000-000000000014', 5720, current_date - 105,
   'upi', 'kseb_fees', 'UPI 6610023311', '00000000-0000-0000-0000-000000000001');

-- ---------- Projects (trigger seeds 8 milestones each) ----------
insert into public.projects (
  id, work_order_id, coordinator_id, current_stage, is_completed, started_at, completed_at
) values
  ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000002', 'material_dispatch', false, now() - interval '25 days', null),
  ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000004',
   '00000000-0000-0000-0000-000000000002', 'structure_fabrication', false, now() - interval '15 days', null),
  ('20000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000006',
   '00000000-0000-0000-0000-000000000003', 'kseb_portal_registration', false, now() - interval '12 days', null),
  ('20000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000007',
   '00000000-0000-0000-0000-000000000003', 'kseb_portal_registration', false, now() - interval '20 days', null),
  ('20000000-0000-0000-0000-000000000005', '10000000-0000-0000-0000-000000000009',
   '00000000-0000-0000-0000-000000000004', 'panel_installation', false, now() - interval '35 days', null),
  ('20000000-0000-0000-0000-000000000006', '10000000-0000-0000-0000-000000000010',
   '00000000-0000-0000-0000-000000000004', 'wcr_submitted', false, now() - interval '50 days', null),
  ('20000000-0000-0000-0000-000000000007', '10000000-0000-0000-0000-000000000012',
   '00000000-0000-0000-0000-000000000005', 'meter_installation', false, now() - interval '42 days', null),
  ('20000000-0000-0000-0000-000000000008', '10000000-0000-0000-0000-000000000005',
   '00000000-0000-0000-0000-000000000002', 'plant_commissioning', true, now() - interval '85 days', now() - interval '5 days'),
  ('20000000-0000-0000-0000-000000000009', '10000000-0000-0000-0000-000000000014',
   '00000000-0000-0000-0000-000000000005', 'plant_commissioning', true, now() - interval '115 days', now() - interval '40 days');

-- ---------- KSEB feasibility ----------
-- A feasibility is valid 30 days from its date and is never renewed: the plant
-- must be commissioned by then. The work order gets the same date (trigger).
-- P1: 25 days in  -> 5 days left (expiring soon)
update public.projects set feasibility_date = current_date - 25
  where id = '20000000-0000-0000-0000-000000000001';
-- P2: 40 days in  -> expired 10 days ago
update public.projects set feasibility_date = current_date - 40
  where id = '20000000-0000-0000-0000-000000000002';
-- P5: 10 days in  -> 20 days left, on track
update public.projects set feasibility_date = current_date - 10
  where id = '20000000-0000-0000-0000-000000000005';
-- P6: 45 days in  -> expired 15 days ago
update public.projects set feasibility_date = current_date - 45
  where id = '20000000-0000-0000-0000-000000000006';
-- P8 (Mary, commissioned 5 days ago) and P9 (Latha, 40 days ago): closed, from
-- the days before the no-renewal rule.
update public.projects set feasibility_date = current_date - 70
  where id = '20000000-0000-0000-0000-000000000008';
update public.projects set feasibility_date = current_date - 100
  where id = '20000000-0000-0000-0000-000000000009';

-- Pending sales logged with their feasibility (the clock runs before approval).
-- Meera Nair: 6 days in -> 24 days left. Asha Mohan: 22 days in -> 8 days left.
update public.work_orders set feasibility_date = current_date - 6
  where id = '10000000-0000-0000-0000-000000000002';
update public.work_orders set feasibility_date = current_date - 22
  where id = '10000000-0000-0000-0000-000000000013';
-- The site survey is recorded on the work order too (solar only). Meera has
-- both dates, so she can be approved; Asha has her feasibility but no survey
-- yet, and the other pending solar sales have neither — approval is refused
-- until both are recorded.
update public.work_orders set site_survey_on = current_date - 9
  where id = '10000000-0000-0000-0000-000000000002';

-- ---------- Coordinator incentives ----------
-- One row per coordinator of a sale (opened when they join it); the office sets
-- the agreed amount and records what is paid out of it in dated instalments
-- (paid_on is derived from them). The stamps (updated_by, cancelled_by below) come from auth.uid(), so
-- act as the admin for the statements that set them; cleared again after the
-- 2026-10-22 demo rows.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', false);
-- P1 (Anand Kumar, Rahul): pending
update public.coordinator_incentives set amount = 3000
  where work_order_id = '10000000-0000-0000-0000-000000000001'
    and coordinator_id = '00000000-0000-0000-0000-000000000002';
-- P5 (George Varghese, Arun): pending
update public.coordinator_incentives set amount = 5000
  where work_order_id = '10000000-0000-0000-0000-000000000009'
    and coordinator_id = '00000000-0000-0000-0000-000000000004';
-- P8 (Mary Jose, Rahul): paid (one instalment settles it; paid_on is derived)
update public.coordinator_incentives set amount = 5000
  where work_order_id = '10000000-0000-0000-0000-000000000005'
    and coordinator_id = '00000000-0000-0000-0000-000000000002';
insert into public.coordinator_incentive_payments
  (work_order_id, coordinator_id, amount, paid_on, note)
values ('10000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-000000000002',
        5000, current_date - 2, 'Paid in full');
-- P9 (Latha Krishnan, Sneha): pending
update public.coordinator_incentives set amount = 4000
  where work_order_id = '10000000-0000-0000-0000-000000000014'
    and coordinator_id = '00000000-0000-0000-0000-000000000005';

-- ---------- Milestone progress per project ----------
-- Helper: complete sort_orders 1..(n-1), set sort_order n in_progress

-- P1: material_dispatch (sort 2)
update public.project_milestones set status = 'completed', completed_at = now() - interval '22 days'
  where project_id = '20000000-0000-0000-0000-000000000001' and sort_order < 2;
update public.project_milestones set status = 'in_progress'
  where project_id = '20000000-0000-0000-0000-000000000001' and sort_order = 2;

-- P2: structure_fabrication (sort 3)
update public.project_milestones set status = 'completed', completed_at = now() - interval '12 days'
  where project_id = '20000000-0000-0000-0000-000000000002' and sort_order < 3;
update public.project_milestones set status = 'in_progress'
  where project_id = '20000000-0000-0000-0000-000000000002' and sort_order = 3;

-- P3: kseb_portal_registration (sort 1)
update public.project_milestones set status = 'in_progress'
  where project_id = '20000000-0000-0000-0000-000000000003' and sort_order = 1;

-- P4: kseb_portal_registration (sort 1)
update public.project_milestones set status = 'in_progress'
  where project_id = '20000000-0000-0000-0000-000000000004' and sort_order = 1;

-- P5: panel_installation (sort 4)
update public.project_milestones set status = 'completed', completed_at = now() - interval '28 days'
  where project_id = '20000000-0000-0000-0000-000000000005' and sort_order < 4;
update public.project_milestones set status = 'in_progress'
  where project_id = '20000000-0000-0000-0000-000000000005' and sort_order = 4;

-- P6: wcr_submitted (sort 5)
update public.project_milestones set status = 'completed', completed_at = now() - interval '40 days'
  where project_id = '20000000-0000-0000-0000-000000000006' and sort_order < 5;
update public.project_milestones set status = 'in_progress'
  where project_id = '20000000-0000-0000-0000-000000000006' and sort_order = 5;

-- P7: meter_installation (sort 6)
update public.project_milestones set status = 'completed', completed_at = now() - interval '35 days'
  where project_id = '20000000-0000-0000-0000-000000000007' and sort_order < 6;
update public.project_milestones set status = 'in_progress'
  where project_id = '20000000-0000-0000-0000-000000000007' and sort_order = 6;

-- P8: plant_commissioning — fully commissioned (payment still outstanding)
update public.project_milestones set status = 'completed', completed_at = now() - interval '5 days'
  where project_id = '20000000-0000-0000-0000-000000000008';

-- P9: plant_commissioning — fully commissioned and fully paid
update public.project_milestones set status = 'completed', completed_at = now() - interval '40 days'
  where project_id = '20000000-0000-0000-0000-000000000009';

-- ---------- Release 2026-10-22: shared sale, custom plan, cancelled / refunded ----------
-- NEW ids only; everything above is unchanged. The session still acts as the
-- admin (see the incentives above).
insert into public.work_orders (
  id, coordinator_id, client_name, client_phone, address,
  plant_capacity, plan_type, advance_amount, total_cost, order_date, status,
  consumer_number, kseb_section, financing_type, loan_bank_name
) values
  -- Harikrishnan Nair: a sale Rahul and Priya made together (Rahul logged it).
  ('10000000-0000-0000-0000-000000000015', '00000000-0000-0000-0000-000000000002',
   'Harikrishnan Nair', '+91 98470 60606', 'Edappally, Kochi, Kerala',
   '6kW', 'solar', 30000, 360000, current_date - 20, 'approved',
   '1156789066666', 'Edappally', 'self', null),
  -- Sreedevi Amma: a custom plan — not a kW plant, so no KSEB process.
  ('10000000-0000-0000-0000-000000000016', '00000000-0000-0000-0000-000000000004',
   'Sreedevi Amma', '+91 98470 70707', 'Perumbavoor, Kerala',
   'Inverter + panel', 'custom', 10000, 42000, current_date - 9, 'approved',
   null, null, 'self', null),
  -- Thomas Kurian: cancelled (the loan was never sanctioned).
  ('10000000-0000-0000-0000-000000000017', '00000000-0000-0000-0000-000000000005',
   'Thomas Kurian', '+91 98470 80808', 'Adoor, Pathanamthitta, Kerala',
   '5kW', 'solar', 25000, 300000, current_date - 75, 'approved',
   null, 'Adoor', 'loan', 'Union Bank of India'),
  -- Ibrahim Kutty: refunded (what was collected went back to the customer).
  ('10000000-0000-0000-0000-000000000018', '00000000-0000-0000-0000-000000000003',
   'Ibrahim Kutty', '+91 98470 90909', 'Thodupuzha, Idukki, Kerala',
   '3kW', 'solar', 15000, 175000, current_date - 100, 'approved',
   null, 'Thodupuzha', 'self', null);

-- Rahul + Priya share Harikrishnan's sale. Rahul stays the first coordinator.
select public.set_work_order_coordinators(
  '10000000-0000-0000-0000-000000000015',
  array['00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000003']::uuid[]
);

-- Projects (the plan decides the milestones: 8 for solar, a single Handover
-- step for the custom plan, whose stage is forced to plant_commissioning).
insert into public.projects (
  id, work_order_id, coordinator_id, current_stage, is_completed, started_at, completed_at
) values
  ('20000000-0000-0000-0000-000000000010', '10000000-0000-0000-0000-000000000015',
   '00000000-0000-0000-0000-000000000002', 'kseb_inspection_meter', false, now() - interval '18 days', null),
  ('20000000-0000-0000-0000-000000000011', '10000000-0000-0000-0000-000000000016',
   '00000000-0000-0000-0000-000000000004', 'plant_commissioning', false, now() - interval '8 days', null),
  ('20000000-0000-0000-0000-000000000012', '10000000-0000-0000-0000-000000000017',
   '00000000-0000-0000-0000-000000000005', 'kseb_portal_registration', false, now() - interval '70 days', null),
  ('20000000-0000-0000-0000-000000000013', '10000000-0000-0000-0000-000000000018',
   '00000000-0000-0000-0000-000000000003', 'material_dispatch', false, now() - interval '95 days', null);

-- P10 (shared): 15 days into its feasibility.
update public.projects set feasibility_date = current_date - 15
  where id = '20000000-0000-0000-0000-000000000010';
-- P12 (cancelled) and P13 (refunded) were mid-pipeline when they stopped.
update public.projects set feasibility_date = current_date - 70
  where id = '20000000-0000-0000-0000-000000000012';
update public.projects set feasibility_date = current_date - 95
  where id = '20000000-0000-0000-0000-000000000013';

-- Milestone progress.
-- P10: kseb_inspection_meter (sort 7)
update public.project_milestones set status = 'completed', completed_at = now() - interval '12 days'
  where project_id = '20000000-0000-0000-0000-000000000010' and sort_order < 7;
update public.project_milestones set status = 'in_progress'
  where project_id = '20000000-0000-0000-0000-000000000010' and sort_order = 7;
-- P11 (custom): the one Handover step is under way
update public.project_milestones set status = 'in_progress'
  where project_id = '20000000-0000-0000-0000-000000000011';
-- P12: kseb_portal_registration (sort 1) when it was cancelled
update public.project_milestones set status = 'in_progress'
  where project_id = '20000000-0000-0000-0000-000000000012' and sort_order = 1;
-- P13: material_dispatch (sort 2) when it was refunded
update public.project_milestones set status = 'completed', completed_at = now() - interval '70 days'
  where project_id = '20000000-0000-0000-0000-000000000013' and sort_order < 2;
update public.project_milestones set status = 'in_progress'
  where project_id = '20000000-0000-0000-0000-000000000013' and sort_order = 2;

-- Money collected stays in the ledger for good: Ibrahim's refund is recorded in
-- the project's remarks, not as a negative payment.
insert into public.payments (
  work_order_id, amount, paid_on, method, purpose, reference, recorded_by
) values
  ('10000000-0000-0000-0000-000000000015', 90000, current_date - 8,
   'bank_transfer', 'contract', 'UTR 7741002290', '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-000000000018', 80000, current_date - 60,
   'bank_transfer', 'contract', 'UTR 5530981177', '00000000-0000-0000-0000-000000000001');

-- Different incentives for the two people on the shared sale.
update public.coordinator_incentives set amount = 4000
  where work_order_id = '10000000-0000-0000-0000-000000000015'
    and coordinator_id = '00000000-0000-0000-0000-000000000002';
update public.coordinator_incentives set amount = 2500
  where work_order_id = '10000000-0000-0000-0000-000000000015'
    and coordinator_id = '00000000-0000-0000-0000-000000000003';
insert into public.coordinator_incentive_payments
  (work_order_id, coordinator_id, amount, paid_on, note)
values ('10000000-0000-0000-0000-000000000015', '00000000-0000-0000-0000-000000000003',
        2500, current_date - 1, 'Paid in full');

-- Cancelled / refunded: the feasibility clock stopped on the day (P12 35 days
-- after its date, P13 75 days after — both past the 30-day validity).
update public.projects set
  cancellation = 'cancelled', cancelled_on = current_date - 35,
  cancellation_remarks = 'Customer withdrew before the KSEB feasibility — the bank did not sanction the loan.'
  where id = '20000000-0000-0000-0000-000000000012';
update public.projects set
  cancellation = 'refunded', cancelled_on = current_date - 20,
  cancellation_remarks = format(
    'Refunded ₹95,000 (advance ₹15,000 + instalment ₹80,000) by bank transfer on %s.',
    to_char(current_date - 20, 'DD Mon YYYY'))
  where id = '20000000-0000-0000-0000-000000000013';

-- ---------- Release 2026-11-04: refund, write-off, fees paid by the office, instalments ----------
-- NEW ids only. The session still acts as the admin (recorded_by, stamps).
insert into public.work_orders (
  id, coordinator_id, client_name, client_phone, address,
  plant_capacity, plan_type, advance_amount, advance_method, advance_paid_on,
  advance_reference, total_cost, order_date, status,
  consumer_number, kseb_section, financing_type, loan_bank_name
) values
  -- Gopinathan Pillai: collected ₹10,000 more than the contract and sent it back.
  ('10000000-0000-0000-0000-000000000019', '00000000-0000-0000-0000-000000000002',
   'Gopinathan Pillai', '+91 98470 12121', 'Ettumanoor, Kottayam, Kerala',
   '5kW', 'solar', 40000, 'upi', current_date - 112, 'UPI 4410021199',
   300000, current_date - 115, 'approved',
   '1156789088888', 'Ettumanoor', 'self', null),
  -- Sathyan Nambiar: ₹800 short at handover; the office let it go.
  ('10000000-0000-0000-0000-000000000020', '00000000-0000-0000-0000-000000000003',
   'Sathyan Nambiar', '+91 98470 13131', 'Chengannur, Alappuzha, Kerala',
   '3kW', 'solar', 15000, 'bank_transfer', current_date - 133, 'UTR 8820113345',
   175000, current_date - 135, 'approved',
   '1156789055555', 'Chengannur', 'self', null);

insert into public.projects (
  id, work_order_id, coordinator_id, current_stage, is_completed, started_at, completed_at
) values
  ('20000000-0000-0000-0000-000000000014', '10000000-0000-0000-0000-000000000019',
   '00000000-0000-0000-0000-000000000002', 'plant_commissioning', true,
   now() - interval '105 days', now() - interval '45 days'),
  ('20000000-0000-0000-0000-000000000015', '10000000-0000-0000-0000-000000000020',
   '00000000-0000-0000-0000-000000000003', 'plant_commissioning', true,
   now() - interval '125 days', now() - interval '60 days');
update public.project_milestones set status = 'completed', completed_at = now() - interval '45 days'
  where project_id = '20000000-0000-0000-0000-000000000014';
update public.project_milestones set status = 'completed', completed_at = now() - interval '60 days'
  where project_id = '20000000-0000-0000-0000-000000000015';

-- Gopinathan: advance 40,000 + 1,50,000 + 1,20,000 = 3,10,000 against 3,00,000;
--   ₹10,000 went back, so the net received is exactly the contract.
-- Sathyan: advance 15,000 + 1,59,200 = 1,74,200 against 1,75,000; the ₹800 is
--   written off (the reason is required), so the sale is settled.
-- KSEB fees stay apart from the contract: one the customer paid through BSS,
--   one the BSS office paid on the customer's behalf.
insert into public.payments (
  work_order_id, amount, paid_on, method, purpose, reference, notes, paid_by_office, recorded_by
) values
  ('10000000-0000-0000-0000-000000000019', 150000, current_date - 90,
   'bank_transfer', 'contract', 'UTR 6620091144', null, false, '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-000000000019', 120000, current_date - 60,
   'cheque', 'contract', 'CHQ 003317', null, false, '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-000000000019', 10000, current_date - 40,
   'bank_transfer', 'refund', 'UTR 6620099021', 'Excess collected, returned to the customer',
   false, '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-000000000019', 4720, current_date - 112,
   'upi', 'kseb_fees', 'UPI 6610023999', 'KSEB registration, paid by the customer',
   false, '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-000000000020', 159200, current_date - 100,
   'bank_transfer', 'contract', 'UTR 7710045522', null, false, '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-000000000020', 800, current_date - 62,
   'other', 'write_off', null, 'Customer was ₹800 short at handover; waived by the office',
   false, '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-000000000020', 5720, current_date - 128,
   'cash', 'kseb_fees', null, 'KSEB registration and meter fee, paid by the BSS office for the customer',
   true, '00000000-0000-0000-0000-000000000001');

-- Incentives in instalments: Rahul's ₹6,000 is paid ₹4,000 so far; Priya's
-- ₹3,500 was paid in two parts and is settled.
update public.coordinator_incentives set amount = 6000
  where work_order_id = '10000000-0000-0000-0000-000000000019'
    and coordinator_id = '00000000-0000-0000-0000-000000000002';
update public.coordinator_incentives set amount = 3500
  where work_order_id = '10000000-0000-0000-0000-000000000020'
    and coordinator_id = '00000000-0000-0000-0000-000000000003';
insert into public.coordinator_incentive_payments
  (work_order_id, coordinator_id, amount, paid_on, note)
values
  ('10000000-0000-0000-0000-000000000019', '00000000-0000-0000-0000-000000000002',
   2000, current_date - 30, 'First instalment'),
  ('10000000-0000-0000-0000-000000000019', '00000000-0000-0000-0000-000000000002',
   2000, current_date - 10, 'Second instalment'),
  ('10000000-0000-0000-0000-000000000020', '00000000-0000-0000-0000-000000000003',
   2000, current_date - 50, 'On handover'),
  ('10000000-0000-0000-0000-000000000020', '00000000-0000-0000-0000-000000000003',
   1500, current_date - 40, 'Balance');

-- ---------- Release 2026-12-17: plant brands, documents handover, stage clock ----------
-- The session still acts as the admin (documents_handed_over_by is stamped
-- from it). Commissioned solar plants carry their panel and inverter brands —
-- clearly fake names, until the owner's lists arrive.
update public.projects set panel_brand = 'Demo Panels A', inverter_brand = 'Demo Inverters X'
  where id in ('20000000-0000-0000-0000-000000000008', '20000000-0000-0000-0000-000000000014');
update public.projects set panel_brand = 'Demo Panels B', inverter_brand = 'Demo Inverters X'
  where id = '20000000-0000-0000-0000-000000000009';
update public.projects set panel_brand = 'Demo Panels A', inverter_brand = 'Demo Inverters Y'
  where id = '20000000-0000-0000-0000-000000000015';

-- Invoices & certificates: Gopinathan's and Sathyan's were handed over; Latha
-- Krishnan's (commissioned, paid in full) are ready to hand over. Mary Jose
-- still owes money, so hers are not due yet.
update public.projects set
  documents_handed_over_on = current_date - 40,
  documents_note = 'Invoice, warranty cards and the KSEB synchronisation certificate'
  where id = '20000000-0000-0000-0000-000000000014';
update public.projects set documents_handed_over_on = current_date - 55
  where id = '20000000-0000-0000-0000-000000000015';

-- ---------- Release 2026-12-18: Faisal's own sale ----------
-- Noushad Ali: Faisal's (coordinator + engineer) sale, early in the pipeline.
insert into public.work_orders (
  id, coordinator_id, client_name, client_phone, address,
  plant_capacity, advance_amount, total_cost, order_date, status,
  consumer_number, kseb_section, financing_type
) values
  ('10000000-0000-0000-0000-000000000021', '00000000-0000-0000-0000-000000000010',
   'Noushad Ali', '+91 98470 60606', 'Kottarakkara, Kollam, Kerala',
   '3kW', 20000, 190000, current_date - 9, 'approved',
   '1156789044444', 'Kottarakkara', 'self');
insert into public.projects (
  id, work_order_id, coordinator_id, current_stage, is_completed, started_at, completed_at
) values
  ('20000000-0000-0000-0000-000000000016', '10000000-0000-0000-0000-000000000021',
   '00000000-0000-0000-0000-000000000010', 'kseb_portal_registration', false,
   now() - interval '8 days', null);
update public.project_milestones set status = 'in_progress'
  where project_id = '20000000-0000-0000-0000-000000000016' and sort_order = 1;

-- Back to a context with no signed-in user.
select set_config('request.jwt.claim.sub', '', false);

-- Days in the current stage: since the last milestone before it was completed
-- (else since the start), as the migration backfills existing projects. Only
-- a server context may write the clock (guard_project_stage_clock()).
update public.projects p
   set stage_entered_at = greatest(p.started_at, (
     select max(m.completed_at)
     from public.project_milestones m
     join public.project_milestones cur
       on cur.project_id = m.project_id and cur.stage = p.current_stage
     where m.project_id = p.id
       and m.status = 'completed'
       and m.sort_order < cur.sort_order
   ));

-- Faisal goes back to working as a coordinator (switching is his own, or a
-- server context's).
update public.profiles set role = 'coordinator'
  where id = '00000000-0000-0000-0000-000000000010';

-- ---------- Service-only plants ----------
-- Plants BSS services but did not install. Recorded by the desk (the stamp
-- comes from the session, so a server context keeps the name it gives).
insert into public.service_plants (
  id, client_name, client_phone, address, location_url, consumer_number,
  kseb_section, plant_capacity, panel_brand, inverter_brand, installer,
  installed_on, notes, created_by, created_at, updated_at
) values
  ('40000000-0000-0000-0000-000000000001', 'Babu Raj', '+91 94470 31313',
   'TC 12/345, Pattom, Thiruvananthapuram, Kerala', null, '11456 7890-1234',
   'Pattom', '3kW', 'Demo Panels C', 'Demo Inverters X', 'SunTech Installers',
   current_date - 700, 'Terrace on the second floor; the stairs are behind the gate.',
   '00000000-0000-0000-0000-000000000009', now() - interval '40 days', now() - interval '40 days'),
  ('40000000-0000-0000-0000-000000000002', 'Mohammed Rafi', '+91 94470 42424',
   'Near the Juma Masjid, Thalassery Road, Kannur, Kerala',
   'https://maps.google.com/?q=11.8745,75.3704', null,
   'Thalassery', '5kW', null, null, 'BSS',
   null, null,
   '00000000-0000-0000-0000-000000000001', now() - interval '60 days', now() - interval '60 days');

-- ---------- Service Tickets ----------
insert into public.service_tickets (
  id, project_id, ticket_no, ticket_type, status, assigned_to,
  scheduled_date, service_date,
  sys_capacity, sys_make, sys_model, sys_serial_no,
  bat_capacity_ah, bat_make, bat_qty, bat_bank_nos,
  spv_module_capacity, spv_make, spv_total_nos, spv_total_watts, spv_no_of_strings,
  spv_string_readings, mppt_readings,
  battery_voltage, charging_current, battery_water_level,
  nature_of_complaint, defects_found, action_taken,
  service_charge, cost_of_spares, amc_charge, total,
  created_by
) values
  (
    '30000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000001',
    'BSS-2606-1001', 'routine_6m', 'completed',
    '00000000-0000-0000-0000-000000000007',
    current_date - 5, current_date - 5,
    '3kW', 'Luminous', 'NXG-3000', 'SN-3KW-00123',
    '150AH', 'Exide', 2, 1,
    '545W', 'Adani', 6, 3270, 1,
    '[{"string":1,"voltage":"385","ampere":"7.8"}]'::jsonb,
    '[{"mppt":1,"in_volt":"390","out_volt":"230","in_ampere":"7.5","out_ampere":"12.8"}]'::jsonb,
    '26.4', '11.2', 'Normal',
    'Routine 6-month preventive maintenance',
    'Minor dust accumulation on panels; loose DC connector',
    'Cleaned panels, re-terminated DC connector, tightened structure bolts',
    1500, 350, 0, 1850,
    '00000000-0000-0000-0000-000000000001'
  ),
  (
    '30000000-0000-0000-0000-000000000002',
    '20000000-0000-0000-0000-000000000005',
    'BSS-2606-1002', 'adhoc', 'in_progress',
    '00000000-0000-0000-0000-000000000008',
    current_date - 1, null,
    '5kW', 'Microtek', 'MSUN-5000', 'SN-5KW-00456',
    '200AH', 'Luminous', 4, 1,
    '540W', 'Waaree', 10, 5400, 2,
    '[]'::jsonb, '[]'::jsonb,
    null, null, null,
    'Inverter showing fault code E05 after recent rains',
    null, null,
    0, 0, 0, 0,
    '00000000-0000-0000-0000-000000000001'
  ),
  (
    '30000000-0000-0000-0000-000000000003',
    '20000000-0000-0000-0000-000000000008',
    'BSS-2606-1003', 'routine_6m', 'completed',
    '00000000-0000-0000-0000-000000000007',
    current_date - 30, current_date - 30,
    '5kW', 'Su-Kam', 'Shark 5000', 'SN-5KW-00789',
    '150AH', 'Exide', 4, 1,
    '545W', 'Adani', 10, 5450, 2,
    '[{"string":1,"voltage":"390","ampere":"8.1"},{"string":2,"voltage":"388","ampere":"7.9"}]'::jsonb,
    '[{"mppt":1,"in_volt":"395","out_volt":"230","in_ampere":"8.0","out_ampere":"14.2"}]'::jsonb,
    '27.1', '12.5', 'Normal',
    'Post-commissioning 6-month check',
    'None',
    'All parameters within range; plant commissioned successfully',
    1200, 0, 500, 1700,
    '00000000-0000-0000-0000-000000000001'
  ),
  (
    '30000000-0000-0000-0000-000000000004',
    '20000000-0000-0000-0000-000000000007',
    'BSS-2606-1004', 'routine_6m', 'scheduled',
    '00000000-0000-0000-0000-000000000008',
    current_date + 7, null,
    '3kW', 'Luminous', 'NXG-3000', 'SN-3KW-00234',
    '150AH', 'Exide', 2, 1,
    '545W', 'Adani', 6, 3270, 1,
    '[]'::jsonb, '[]'::jsonb,
    null, null, null,
    'Scheduled routine check before KSEB meter inspection',
    null, null,
    0, 0, 0, 0,
    '00000000-0000-0000-0000-000000000001'
  ),
  -- Faisal's engineer job, given while he works as a coordinator: Deepa
  -- Pillai is Arun's client, so as a coordinator Faisal does not see it.
  (
    '30000000-0000-0000-0000-000000000005',
    '20000000-0000-0000-0000-000000000006',
    'BSS-2606-1005', 'adhoc', 'scheduled',
    '00000000-0000-0000-0000-000000000010',
    current_date + 3, null,
    '10kW', null, null, null,
    null, null, null, null,
    null, null, null, null, null,
    '[]'::jsonb, '[]'::jsonb,
    null, null, null,
    'Inverter does not start since installation — check before the KSEB inspection',
    null, null,
    0, 0, 0, 0,
    '00000000-0000-0000-0000-000000000001'
  );

-- Service-only plants' tickets and two past visits to Sathyan Nambiar's BSS
-- plant (P15, Priya's client), so their pages show previous visits.
insert into public.service_tickets (
  id, project_id, service_plant_id, ticket_no, ticket_type, status, assigned_to,
  scheduled_date, service_date,
  sys_capacity, sys_make, sys_model, sys_serial_no, spv_make,
  nature_of_complaint, defects_found, action_taken,
  service_charge, cost_of_spares, amc_charge, total,
  created_by, created_at, updated_at, closed_at
) values
  -- Babu Raj: visited 20 days ago; a new complaint, not yet given to anyone.
  ('30000000-0000-0000-0000-000000000006', null, '40000000-0000-0000-0000-000000000001',
   'BSS-2606-1006', 'adhoc', 'completed', '00000000-0000-0000-0000-000000000007',
   current_date - 20, current_date - 20,
   '3kW', 'Demo Inverters X', 'DX-3000', 'SN-DX3K-0042', 'Demo Panels C',
   'Inverter shuts down every afternoon',
   'Inverter overheating: its cooling fan was jammed with dust',
   'Cleaned and freed the fan; advised a shade over the inverter',
   800, 0, 0, 800,
   '00000000-0000-0000-0000-000000000009',
   now() - interval '22 days', now() - interval '20 days', now() - interval '20 days'),
  ('30000000-0000-0000-0000-000000000007', null, '40000000-0000-0000-0000-000000000001',
   'BSS-2606-1007', 'adhoc', 'open', null,
   null, null,
   null, null, null, null, null,
   'Generation has dropped by half since last week',
   null, null,
   0, 0, 0, 0,
   '00000000-0000-0000-0000-000000000009',
   now() - interval '1 day', now() - interval '1 day', null),
  -- Mohammed Rafi: cleaned 45 days ago; Anil goes next (the brands are not on
  -- record yet — he can add them).
  ('30000000-0000-0000-0000-000000000008', null, '40000000-0000-0000-0000-000000000002',
   'BSS-2606-1008', 'adhoc', 'completed', '00000000-0000-0000-0000-000000000008',
   current_date - 45, current_date - 45,
   '5kW', 'Demo Inverters Y', 'DY-5000', 'SN-DY5K-0107', null,
   'Low output; the panels have not been cleaned for a year',
   'Heavy bird droppings on the panels; one MC4 connector melted',
   'Cleaned the panels and replaced the MC4 connector',
   1200, 150, 0, 1350,
   '00000000-0000-0000-0000-000000000001',
   now() - interval '47 days', now() - interval '45 days', now() - interval '45 days'),
  ('30000000-0000-0000-0000-000000000009', null, '40000000-0000-0000-0000-000000000002',
   'BSS-2606-1009', 'adhoc', 'scheduled', '00000000-0000-0000-0000-000000000007',
   current_date + 2, null,
   null, null, null, null, null,
   'Inverter shows "Grid fault" in the mornings',
   null, null,
   0, 0, 0, 0,
   '00000000-0000-0000-0000-000000000009',
   now() - interval '2 days', now() - interval '2 days', null),
  -- Sathyan Nambiar (BSS, commissioned 60 days ago): two visits since.
  ('30000000-0000-0000-0000-000000000010', '20000000-0000-0000-0000-000000000015', null,
   'BSS-2606-1010', 'routine_6m', 'completed', '00000000-0000-0000-0000-000000000008',
   current_date - 50, current_date - 50,
   '3kW', 'Demo Inverters Y', 'DY-3000', 'SN-DY3K-0311', 'Demo Panels A',
   'First check after commissioning',
   'None',
   'All readings normal; panels cleaned',
   0, 0, 0, 0,
   '00000000-0000-0000-0000-000000000001',
   now() - interval '52 days', now() - interval '50 days', now() - interval '50 days'),
  ('30000000-0000-0000-0000-000000000011', '20000000-0000-0000-0000-000000000015', null,
   'BSS-2606-1011', 'adhoc', 'completed', '00000000-0000-0000-0000-000000000007',
   current_date - 15, current_date - 15,
   '3kW', 'Demo Inverters Y', 'DY-3000', 'SN-DY3K-0311', 'Demo Panels A',
   'Export on the meter is lower than the generation',
   'Loose AC terminal at the ACDB',
   'Re-terminated and tightened the AC terminals',
   500, 0, 0, 500,
   '00000000-0000-0000-0000-000000000009',
   now() - interval '17 days', now() - interval '15 days', now() - interval '15 days');

-- ---------- Notifications (demo inbox) ----------
insert into public.notifications (recipient_id, type, title, body, link, created_at) values
  ('00000000-0000-0000-0000-000000000001', 'work_order.submitted',
   'New work order from Rahul Menon', 'Joseph Thomas · 8kW',
   '/work-orders/10000000-0000-0000-0000-000000000003', now() - interval '3 days'),
  ('00000000-0000-0000-0000-000000000006', 'work_order.submitted',
   'New work order from Rahul Menon', 'Joseph Thomas · 8kW',
   '/work-orders/10000000-0000-0000-0000-000000000003', now() - interval '3 days'),
  ('00000000-0000-0000-0000-000000000002', 'work_order.approved',
   'Work order approved', 'Anand Kumar is now an active project.',
   '/projects/20000000-0000-0000-0000-000000000001', now() - interval '25 days'),
  ('00000000-0000-0000-0000-000000000002', 'incentive.updated',
   'Incentive set: ₹5,000', 'Mary Jose — paid',
   '/projects/20000000-0000-0000-0000-000000000008', now() - interval '2 days'),
  ('00000000-0000-0000-0000-000000000008', 'ticket.assigned',
   'New service ticket BSS-2606-1002', 'George Varghese — inverter fault E05',
   '/tickets/30000000-0000-0000-0000-000000000002', now() - interval '1 day');
