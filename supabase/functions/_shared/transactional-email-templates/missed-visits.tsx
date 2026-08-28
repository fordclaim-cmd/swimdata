/// <reference types="npm:@types/react@18.3.1" />
import * as React from 'npm:react@18.3.1'
import {
  Body, Container, Head, Heading, Hr, Html, Preview, Section, Text,
} from 'npm:@react-email/components@0.0.22'
import type { TemplateEntry } from './registry.ts'

interface MissedVisit {
  location_name?: string
  address?: string
  technician_name?: string
  scheduled_time?: string
  status?: string
}

interface Props {
  // Was the platform operator's name, hardcoded into the footer of an
  // alert that is sent on behalf of whichever tenant is configured.
  company_name?: string
  report_date?: string
  total_scheduled?: number
  missed_count?: number
  visits?: MissedVisit[]
}

const MissedVisitsEmail = ({
  company_name,
  report_date, total_scheduled, missed_count, visits = [],
}: Props) => (
  <Html lang="en" dir="ltr">
    <Head />
    <Preview>{`${missed_count ?? visits.length} uncompleted stop(s) on ${report_date || 'today'}`}</Preview>
    <Body style={main}>
      <Container style={container}>
        <Heading style={h1}>Uncompleted stops — {report_date || 'today'}</Heading>
        <Text style={text}>
          {missed_count ?? visits.length} of {total_scheduled ?? visits.length} scheduled
          stops were not marked complete. No customer reports were sent for these.
        </Text>
        <Hr style={hr} />
        {visits.map((v, i) => (
          <Section key={i} style={row}>
            <Text style={rowTitle}>{v.location_name || 'Unnamed pool'}</Text>
            {v.address && <Text style={rowMeta}>{v.address}</Text>}
            <Text style={rowMeta}>
              Tech: {v.technician_name || 'Unassigned'}
              {v.scheduled_time ? ` · ${v.scheduled_time}` : ''}
              {v.status ? ` · ${v.status}` : ''}
            </Text>
          </Section>
        ))}
        <Hr style={hr} />
        <Text style={footer}>
          {company_name ? `${company_name} — ` : ''}automated internal alert
        </Text>
      </Container>
    </Body>
  </Html>
)

export const missedVisitsTemplate = {
  component: MissedVisitsEmail,
  subject: (d: Record<string, any>) =>
    `${d?.missed_count ?? 0} uncompleted stop(s) — ${d?.report_date || ''}`.trim(),
  displayName: 'Internal missed visit alert',
  previewData: {
    company_name: 'Blue Water Pools',
    report_date: 'Aug 18, 2026',
    total_scheduled: 42,
    missed_count: 2,
    visits: [
      { location_name: 'Palm Grove Estate', address: '123 Palm Ave, Naples FL', technician_name: 'Brandon Brown', scheduled_time: '10:00', status: 'scheduled' },
      { location_name: 'Coral Bay 14B', address: '88 Coral Way, Bonita Springs FL', technician_name: 'Unassigned', status: 'in_progress' },
    ],
  },
} satisfies TemplateEntry

const main = { backgroundColor: '#ffffff', fontFamily: 'Arial, sans-serif' }
const container = { padding: '28px', maxWidth: '600px', margin: '0 auto' }
const h1 = { fontSize: '20px', fontWeight: 'bold', color: '#0f172a', margin: '0 0 14px' }
const text = { fontSize: '14px', color: '#334155', lineHeight: '1.55', margin: '0 0 12px' }
const row = { margin: '0 0 14px' }
const rowTitle = { fontSize: '14px', fontWeight: 'bold', color: '#0f172a', margin: '0 0 2px' }
const rowMeta = { fontSize: '12px', color: '#64748b', margin: 0 }
const hr = { borderTop: '1px solid #e2e8f0', margin: '18px 0' }
const footer = { fontSize: '11px', color: '#94a3b8', margin: 0 }
