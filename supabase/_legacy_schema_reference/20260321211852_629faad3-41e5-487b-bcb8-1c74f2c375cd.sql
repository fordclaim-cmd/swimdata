
-- 1. Fix profiles: prevent users from self-assigning privileged agent_types
DROP POLICY IF EXISTS "Users can insert own profile" ON profiles;
DROP POLICY IF EXISTS "Users can update own profile" ON profiles;

CREATE POLICY "Users can insert own profile"
ON profiles FOR INSERT TO authenticated
WITH CHECK (
  auth.uid() = user_id
  AND (
    agent_type = 'technician'
    OR has_role(auth.uid(), 'admin')
  )
);

CREATE POLICY "Users can update own profile"
ON profiles FOR UPDATE TO authenticated
USING (auth.uid() = user_id)
WITH CHECK (
  auth.uid() = user_id
  AND (
    agent_type = (SELECT p.agent_type FROM profiles p WHERE p.user_id = auth.uid())
    OR has_role(auth.uid(), 'admin')
  )
);

CREATE POLICY "Admins can manage all profiles"
ON profiles FOR ALL TO authenticated
USING (has_role(auth.uid(), 'admin'))
WITH CHECK (has_role(auth.uid(), 'admin'));

-- 2. Fix equipment UPDATE and INSERT
DROP POLICY IF EXISTS "Agents can update equipment" ON equipment;
DROP POLICY IF EXISTS "Agents can insert equipment" ON equipment;

CREATE POLICY "Agents can update assigned equipment"
ON equipment FOR UPDATE TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM locations l
    WHERE l.id = equipment.location_id AND l.assigned_agent_id = auth.uid()
  ) OR has_role(auth.uid(), 'admin')
);

CREATE POLICY "Agents can insert assigned equipment"
ON equipment FOR INSERT TO authenticated
WITH CHECK (
  EXISTS (
    SELECT 1 FROM locations l
    WHERE l.id = location_id AND l.assigned_agent_id = auth.uid()
  ) OR has_role(auth.uid(), 'admin')
);

-- 3. Fix chemical_readings INSERT
DROP POLICY IF EXISTS "Agents can insert readings" ON chemical_readings;

CREATE POLICY "Agents can insert assigned readings"
ON chemical_readings FOR INSERT TO authenticated
WITH CHECK (
  EXISTS (
    SELECT 1 FROM locations l
    WHERE l.id = location_id AND l.assigned_agent_id = auth.uid()
  ) OR has_role(auth.uid(), 'admin')
);

-- 4. Fix location_photos INSERT
DROP POLICY IF EXISTS "Agents can insert photos" ON location_photos;

CREATE POLICY "Agents can insert assigned photos"
ON location_photos FOR INSERT TO authenticated
WITH CHECK (
  EXISTS (
    SELECT 1 FROM locations l
    WHERE l.id = location_id AND l.assigned_agent_id = auth.uid()
  ) OR has_role(auth.uid(), 'admin')
);

-- 5. Fix checklist_templates INSERT
DROP POLICY IF EXISTS "Agents can insert templates" ON checklist_templates;

CREATE POLICY "Agents can insert assigned templates"
ON checklist_templates FOR INSERT TO authenticated
WITH CHECK (
  location_id IS NULL
  OR EXISTS (
    SELECT 1 FROM locations l
    WHERE l.id = location_id AND l.assigned_agent_id = auth.uid()
  )
  OR has_role(auth.uid(), 'admin')
);

-- 6. Fix checklist_items INSERT
DROP POLICY IF EXISTS "Agents can insert items" ON checklist_items;

CREATE POLICY "Agents can insert items for accessible templates"
ON checklist_items FOR INSERT TO authenticated
WITH CHECK (
  EXISTS (
    SELECT 1 FROM checklist_templates ct
    WHERE ct.id = template_id AND (ct.created_by = auth.uid() OR has_role(auth.uid(), 'admin'))
  )
);

-- 7. Fix jobs INSERT
DROP POLICY IF EXISTS "Agents can insert jobs" ON jobs;

CREATE POLICY "Agents can insert jobs"
ON jobs FOR INSERT TO authenticated
WITH CHECK (
  assigned_agent_id = auth.uid() OR assigned_agent_id IS NULL OR has_role(auth.uid(), 'admin')
);

-- 8. Fix locations INSERT
DROP POLICY IF EXISTS "Agents can insert locations" ON locations;

CREATE POLICY "Agents can insert locations"
ON locations FOR INSERT TO authenticated
WITH CHECK (
  assigned_agent_id = auth.uid() OR assigned_agent_id IS NULL OR has_role(auth.uid(), 'admin')
);
