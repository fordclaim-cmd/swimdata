/// <reference types="npm:@types/react@18.3.1" />
import * as React from 'npm:react@18.3.1'
import {
  Body, Button, Container, Head, Heading, Hr, Html,
  Link, Preview, Section, Text,
} from 'npm:@react-email/components@0.0.22'
import type { TemplateEntry } from './registry.ts'

interface InvoicePortalLinkProps {
  customer_first_name?: string
  invoice_number?: string
  amount_due_formatted?: string
  due_date_formatted?: string
  portal_url?: string
  pay_url?: string
  company_name?: string
  company_email?: string
  message?: string
}

const InvoicePortalLinkEmail = ({
  customer_first_name,
  invoice_number,
  amount_due_formatted,
  due_date_formatted,
  portal_url,
  pay_url,
  company_name,
  company_email,
  message,
}: InvoicePortalLinkProps) => (
  <Html lang="en" dir="ltr">
    <Head />
    <Preview>Invoice {invoice_number ? `#${invoice_number}` : ''} from {company_name || ''}</Preview>
    <Body style={main}>
      <Container style={container}>
        <Heading style={h1}>Invoice from {company_name || 'us'}</Heading>

        <Section style={amountBox}>
          <Text style={amountLabel}>INVOICE BALANCE</Text>
          <Text style={amountValue}>{amount_due_formatted || ''}</Text>
          {due_date_formatted && (
            <Text style={amountDue}>Due {due_date_formatted}</Text>
          )}
        </Section>

        <Section style={{ textAlign: 'center', margin: '24px 0' }}>
          <Button href={pay_url || portal_url} style={button}>
            Pay Invoice
          </Button>
        </Section>

        <Text style={text}>Hi {customer_first_name || 'there'},</Text>
        {message ? (
          <Text style={text}>{message}</Text>
        ) : (
          <>
            <Text style={text}>Thank you for your recent business with us.</Text>
            <Text style={text}>
              Your invoice balance is {amount_due_formatted || ''}
              {due_date_formatted ? `, due ${due_date_formatted}` : ' to be paid upon receipt'}.
            </Text>
          </>
        )}
        {company_email && (
          <Text style={text}>
            Questions? Reach us at{' '}
            <Link href={`mailto:${company_email}`} style={link}>{company_email}</Link>.
          </Text>
        )}

        <Text style={text}>Sincerely,</Text>
        <Text style={text}>{company_name || ''}</Text>

        <Hr style={hr} />
        <Text style={footer}>
          You can also view this invoice anytime in your client portal:&nbsp;
          <Link href={portal_url} style={link}>{portal_url}</Link>
        </Text>
      </Container>
    </Body>
  </Html>
)

export const template = {
  component: InvoicePortalLinkEmail,
  // A subject composed in the send dialog wins. The dialog let the office edit
  // the subject and then threw it away; honouring it here is a smaller change
  // than teaching the pipeline about overrides, and the fallback keeps every
  // other caller identical.
  subject: (d: Record<string, any>) =>
    (typeof d?.custom_subject === 'string' && d.custom_subject.trim()) ||
    `Invoice${d?.invoice_number ? ` #${d.invoice_number}` : ''} from ${d?.company_name || ''}`,
  displayName: 'Invoice with portal link',
  previewData: {
    customer_first_name: 'Joe',
    invoice_number: '2727',
    amount_due_formatted: '$11.00',
    due_date_formatted: 'May 18, 2026',
    portal_url: 'https://example.com/portal/abc123?invoice=xyz',
    company_name: "Florida's Best Pools",
    company_email: 'info@floridasbestpools.com',
  },
} satisfies TemplateEntry

const main = { backgroundColor: '#ffffff', fontFamily: 'Arial, sans-serif' }
const container = { padding: '28px 28px', maxWidth: '560px', margin: '0 auto' }
const h1 = { fontSize: '20px', fontWeight: 'bold', color: '#0f172a', margin: '0 0 18px', textAlign: 'center' as const }
const amountBox = { textAlign: 'center' as const, margin: '12px 0 4px' }
const amountLabel = { fontSize: '11px', letterSpacing: '0.08em', color: '#64748b', margin: 0 }
const amountValue = { fontSize: '34px', fontWeight: 'bold', color: '#0f172a', margin: '4px 0 0' }
const amountDue = { fontSize: '12px', color: '#64748b', margin: '4px 0 0' }
const button = {
  backgroundColor: '#0f172a',
  color: '#ffffff',
  padding: '12px 24px',
  borderRadius: '6px',
  textDecoration: 'none',
  fontWeight: 'bold',
  display: 'inline-block',
  fontSize: '15px',
}
const text = { fontSize: '14px', color: '#334155', lineHeight: '1.55', margin: '0 0 14px' }
const link = { color: '#0f172a', textDecoration: 'underline' }
const hr = { borderTop: '1px solid #e2e8f0', margin: '24px 0 16px' }
const footer = { fontSize: '11px', color: '#94a3b8', margin: 0 }