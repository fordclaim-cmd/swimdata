CREATE POLICY "Assigned techs can insert upgrades"
ON public.recommended_upgrades
FOR INSERT
TO authenticated
WITH CHECK (
  created_by = (SELECT auth.uid())
  AND EXISTS (
    SELECT 1 FROM public.locations l
    WHERE l.id = recommended_upgrades.location_id
      AND l.assigned_agent_id = (SELECT auth.uid())
  )
);

CREATE POLICY "Assigned techs can update own upgrades"
ON public.recommended_upgrades
FOR UPDATE
TO authenticated
USING (
  created_by = (SELECT auth.uid())
  AND EXISTS (
    SELECT 1 FROM public.locations l
    WHERE l.id = recommended_upgrades.location_id
      AND l.assigned_agent_id = (SELECT auth.uid())
  )
)
WITH CHECK (
  created_by = (SELECT auth.uid())
  AND EXISTS (
    SELECT 1 FROM public.locations l
    WHERE l.id = recommended_upgrades.location_id
      AND l.assigned_agent_id = (SELECT auth.uid())
  )
);

CREATE POLICY "Assigned techs can delete own upgrades"
ON public.recommended_upgrades
FOR DELETE
TO authenticated
USING (
  created_by = (SELECT auth.uid())
  AND EXISTS (
    SELECT 1 FROM public.locations l
    WHERE l.id = recommended_upgrades.location_id
      AND l.assigned_agent_id = (SELECT auth.uid())
  )
);