import * as React from 'npm:react@18.3.1'
import {
  Body,
  Button,
  Column,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Img,
  Link,
  Preview,
  Row,
  Section,
  Text,
} from 'npm:@react-email/components@0.0.22'
import type { TemplateEntry } from './registry.ts'

// Company name is per-tenant; it must be passed in, never compiled in.
const FALLBACK_COMPANY_NAME = 'Your pool service'

interface VisitReportProps {
  customer_name?: string
  visit_date?: string
  technician_name?: string
  location_name?: string
  location_address?: string
  intro_text?: string
  sign_off?: string
  notes?: string
  photo_urls?: string[] // signed URLs to inline thumbnails
  view_all_url?: string
  company_name?: string
}

const VisitReportEmail = ({
  company_name,
  customer_name,
  visit_date,
  technician_name,
  location_name,
  location_address,
  intro_text,
  sign_off,
  notes,
  photo_urls = [],
  view_all_url,
}: VisitReportProps) => {
  const greeting = customer_name ? `Hi ${customer_name},` : 'Hi,'
  const intro =
    intro_text ||
    "Here's a summary of the service we performed at your pool today."
  const closing =
    sign_off ||
    'Thanks for trusting us with your pool — please reply to this email with any questions.'

  // Up to 6 thumbs in 2 rows of 3
  const thumbs = photo_urls.slice(0, 6)
  const rows: string[][] = []
  for (let i = 0; i < thumbs.length; i += 3) {
    rows.push(thumbs.slice(i, i + 3))
  }

  return (
    <Html lang="en" dir="ltr">
      <Head />
      <Preview>
        Your pool service report from {company_name || FALLBACK_COMPANY_NAME}
        {visit_date ? ` — ${visit_date}` : ''}
      </Preview>
      <Body style={main}>
        <Container style={container}>
          <Heading style={h1}>{company_name || FALLBACK_COMPANY_NAME}</Heading>
          <Text style={subhead}>Pool Service Report</Text>

          <Hr style={hr} />

          <Text style={greetingStyle}>{greeting}</Text>
          <Text style={text}>{intro}</Text>

          <Section style={metaBox}>
            {visit_date && (
              <Text style={metaRow}>
                <strong style={metaLabel}>Visit Date:&nbsp;</strong>
                {visit_date}
              </Text>
            )}
            {technician_name && (
              <Text style={metaRow}>
                <strong style={metaLabel}>Technician:&nbsp;</strong>
                {technician_name}
              </Text>
            )}
            {(location_name || location_address) && (
              <Text style={metaRow}>
                <strong style={metaLabel}>Pool:&nbsp;</strong>
                {location_name}
                {location_address ? ` — ${location_address}` : ''}
              </Text>
            )}
          </Section>

          {notes && notes.trim() && (
            <>
              <Heading as="h2" style={h2}>
                Technician Notes
              </Heading>
              <Section style={notesBox}>
                <Text style={notesText}>{notes}</Text>
              </Section>
            </>
          )}

          {thumbs.length > 0 && (
            <>
              <Heading as="h2" style={h2}>
                Photos from Today's Visit
              </Heading>
              <Section>
                {rows.map((row, i) => (
                  <Row key={i} style={photoRow}>
                    {row.map((url, j) => (
                      <Column key={j} style={photoCol}>
                        <Img
                          src={url}
                          alt="Pool service photo"
                          width="160"
                          height="160"
                          style={photoImg}
                        />
                      </Column>
                    ))}
                    {/* pad row to 3 columns */}
                    {row.length < 3 &&
                      Array.from({ length: 3 - row.length }).map((_, k) => (
                        <Column key={`pad-${k}`} style={photoCol} />
                      ))}
                  </Row>
                ))}
              </Section>
              {view_all_url && (
                <Section style={{ textAlign: 'center', marginTop: '20px' }}>
                  <Button href={view_all_url} style={button}>
                    View Full Report &amp; All Photos
                  </Button>
                </Section>
              )}
            </>
          )}

          {thumbs.length === 0 && view_all_url && (
            <Section style={{ textAlign: 'center', marginTop: '20px' }}>
              <Button href={view_all_url} style={button}>
                View Full Report
              </Button>
            </Section>
          )}

          <Hr style={hr} />

          <Text style={text}>{closing}</Text>
          <Text style={signature}>
            — The {company_name || FALLBACK_COMPANY_NAME} Team
          </Text>
        </Container>
      </Body>
    </Html>
  )
}

export const template = {
  component: VisitReportEmail,
  subject: (data: Record<string, any>) =>
    `Your pool service report${data?.visit_date ? ` — ${data.visit_date}` : ''}`,
  displayName: 'Visit report to customer',
  previewData: {
    customer_name: 'Jane Smith',
    visit_date: 'May 2, 2026',
    technician_name: 'Carlos M.',
    location_name: 'Backyard Pool',
    location_address: '123 Palm Ave, Miami, FL 33101',
    intro_text:
      "Here's a summary of the service we performed at your pool today.",
    sign_off:
      'Thanks for trusting us with your pool — please reply to this email with any questions.',
    notes:
      'Skimmed surface, brushed walls, vacuumed bottom. Chlorine was a touch low — added 1 lb shock. All equipment running normally.',
    photo_urls: [],
    view_all_url: 'https://example.com/r/preview',
  },
} satisfies TemplateEntry

// ===== styles =====
const main: React.CSSProperties = {
  backgroundColor: '#ffffff',
  fontFamily:
    '"Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif',
}
const container: React.CSSProperties = {
  maxWidth: '600px',
  margin: '0 auto',
  padding: '24px',
}
const h1: React.CSSProperties = {
  color: '#0a2540',
  fontSize: '22px',
  fontWeight: 800,
  margin: '0 0 4px',
  letterSpacing: '-0.01em',
}
const subhead: React.CSSProperties = {
  color: '#b8860b',
  fontSize: '12px',
  fontWeight: 700,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  margin: '0',
}
const h2: React.CSSProperties = {
  color: '#0a2540',
  fontSize: '15px',
  fontWeight: 700,
  margin: '24px 0 10px',
}
const hr: React.CSSProperties = {
  border: 'none',
  borderTop: '1px solid #e6e8eb',
  margin: '20px 0',
}
const greetingStyle: React.CSSProperties = {
  fontSize: '15px',
  color: '#0a2540',
  fontWeight: 600,
  margin: '0 0 8px',
}
const text: React.CSSProperties = {
  fontSize: '14px',
  color: '#374151',
  lineHeight: '1.55',
  margin: '0 0 14px',
}
const metaBox: React.CSSProperties = {
  backgroundColor: '#f7f9fc',
  border: '1px solid #e6e8eb',
  borderRadius: '8px',
  padding: '12px 16px',
  margin: '12px 0 4px',
}
const metaRow: React.CSSProperties = {
  fontSize: '13px',
  color: '#374151',
  margin: '4px 0',
}
const metaLabel: React.CSSProperties = {
  color: '#0a2540',
}
const notesBox: React.CSSProperties = {
  backgroundColor: '#fffbeb',
  border: '1px solid #fde68a',
  borderRadius: '8px',
  padding: '14px 16px',
}
const notesText: React.CSSProperties = {
  fontSize: '14px',
  color: '#374151',
  lineHeight: '1.55',
  margin: '0',
  whiteSpace: 'pre-wrap',
}
const photoRow: React.CSSProperties = { marginBottom: '8px' }
const photoCol: React.CSSProperties = {
  width: '33.33%',
  padding: '4px',
  verticalAlign: 'top',
}
const photoImg: React.CSSProperties = {
  width: '100%',
  height: 'auto',
  borderRadius: '8px',
  display: 'block',
  objectFit: 'cover',
  border: '1px solid #e6e8eb',
}
const button: React.CSSProperties = {
  backgroundColor: '#0a2540',
  color: '#ffffff',
  fontSize: '14px',
  fontWeight: 700,
  textDecoration: 'none',
  padding: '12px 22px',
  borderRadius: '8px',
  display: 'inline-block',
}
const signature: React.CSSProperties = {
  fontSize: '13px',
  color: '#6b7280',
  margin: '8px 0 0',
}