
DO $$
DECLARE
  doug uuid;
BEGIN
  SELECT id INTO doug FROM auth.users
  WHERE lower(coalesce(raw_user_meta_data->>'full_name','')) LIKE '%santiago%'
     OR lower(coalesce(raw_user_meta_data->>'name','')) LIKE '%santiago%'
     OR lower(email) LIKE '%santiago%'
     OR lower(email) LIKE 'doug%'
  ORDER BY created_at
  LIMIT 1;

  IF doug IS NULL THEN
    RAISE EXCEPTION 'Could not find auth user for Doug Santiago';
  END IF;

  RAISE NOTICE 'Doug auth id: %', doug;

  -- Clear current Doug assignments
  UPDATE public.locations SET assigned_agent_id = NULL WHERE assigned_agent_id = doug;

  -- Assign new route
  UPDATE public.locations l
  SET assigned_agent_id = doug, day_of_week = v.dow
  FROM (VALUES
    ('c21aa482-e6f7-491e-93cd-8d899a31bd9f'::uuid, 1),
    ('8d2004cf-0285-46bd-a912-c3600c5abf8d'::uuid, 1),
    ('1fda9a21-8bdf-46e3-839d-863d39e4eb71'::uuid, 1),
    ('827dec9e-ca3d-46bf-90ab-07d912b84dcd'::uuid, 1),
    ('4b6148dc-7926-493b-a015-b408aa5971ac'::uuid, 2),
    ('603ddfd0-dd32-495f-a251-f0c8027b5a07'::uuid, 2),
    ('f0ef2a0b-4085-4432-b7a9-41faf20e5a85'::uuid, 2),
    ('dd1cce03-7870-4aef-a0c1-347bdc89ce58'::uuid, 2),
    ('3ddd60f1-6564-4bb5-b971-ad9ed18fa150'::uuid, 2),
    ('31bd3659-ce51-4c16-86e3-bbe3da7885dc'::uuid, 2),
    ('9f398df4-7275-4bca-bb0e-39fbb68d9065'::uuid, 3),
    ('41219e6f-d4ce-43dd-84e3-f7b0b474ec85'::uuid, 3),
    ('e9839c46-9ffd-4350-9a94-e0d6d9d7ec3e'::uuid, 3),
    ('bffda386-d91c-44d7-a142-0e5f4fecb560'::uuid, 3),
    ('620a2c6f-21d6-4a86-990c-4f839a098268'::uuid, 3),
    ('2d50de67-dfe2-4567-a977-9274a2e82e5e'::uuid, 3),
    ('30a7f3dd-5d5b-4834-8cdc-68235ab1c14c'::uuid, 3),
    ('adb034fc-5c07-4c9b-94b5-375275e9a30d'::uuid, 4),
    ('a30278da-5f19-4e8e-90f5-cf78d3933279'::uuid, 4),
    ('ab11c68d-3288-4d8e-88b7-51da740719d3'::uuid, 4),
    ('6cf8e034-4a39-41e0-be16-e01053b5826e'::uuid, 4),
    ('446ef094-8749-48b2-8f04-5bd24562471e'::uuid, 4),
    ('21893011-0b0b-47bc-88cb-9ad35fd5a519'::uuid, 4),
    ('b9c2ea96-c700-4c62-b7a8-9ad10a1ab124'::uuid, 4),
    ('326d25e1-5f47-4d3a-9acd-d381a0c80149'::uuid, 4),
    ('e4f75f31-3b6d-4746-8c64-41d901bd867f'::uuid, 4),
    ('211a91c5-c5b8-4cd7-917d-1ca3ea516f7b'::uuid, 4),
    ('1e77193b-cb5e-4c3e-8f8d-35b5291a420a'::uuid, 4),
    ('7637216b-9b86-4d78-8a1b-b20b11622be0'::uuid, 4)
  ) AS v(id, dow)
  WHERE l.id = v.id;
END $$;
