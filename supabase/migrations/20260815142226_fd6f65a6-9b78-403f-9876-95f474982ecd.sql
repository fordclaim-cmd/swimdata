UPDATE public.equipment SET
  horsepower = COALESCE(horsepower, substring(notes from '(?i)([0-9]+(?:\.[0-9]+)?)\s*(?:total\s*)?(?:hp|horsepower)')),
  voltage = COALESCE(voltage, substring(notes from '(?i)([0-9]{2,3}(?:\s*/\s*[0-9]{2,3})*)\s*(?:v\y|volts?|vac)')),
  amperage = COALESCE(amperage, substring(notes from '(?i)([0-9]+(?:\.[0-9]+)?(?:\s*/\s*[0-9]+(?:\.[0-9]+)?)*)\s*(?:amps?|amperes?|a\y)')),
  speed_type = COALESCE(speed_type, CASE
    WHEN notes ~* 'variable[- ]?speed' THEN 'Variable speed'
    WHEN notes ~* '(dual|two|2)[- ]?speed' THEN 'Two speed'
    WHEN notes ~* '(single|1)[- ]?speed' THEN 'Single speed' END),
  size = COALESCE(size, substring(notes from '(?i)([0-9.,]+\s*(?:sq\.?\s?ft|sf|gpm|btu/?h?r?|lbs?|gallons?|gal|inch(?:es)?|in))\y')),
  year = COALESCE(year, substring(notes from '\y((?:19|20)[0-9]{2})\y'))
WHERE notes IS NOT NULL
  AND (horsepower IS NULL OR voltage IS NULL OR amperage IS NULL OR speed_type IS NULL OR size IS NULL OR year IS NULL);