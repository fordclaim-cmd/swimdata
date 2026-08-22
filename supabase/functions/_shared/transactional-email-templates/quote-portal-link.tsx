/// <reference types="npm:@types/react@18.3.1" />
import * as React from 'npm:react@18.3.1'
import {
  Body, Button, Container, Head, Heading, Hr, Html,
  Link, Preview, Section, Text,
} from 'npm:@react-email/components@0.0.22'
import type { TemplateEntry } from './registry.ts'

interface QuotePortalLinkProps {
  customer_first_name?: string
  quote_number?: string
  amount_total_formatted?: string
  deposit_formatted?: string
  portal_url?: string
  company_name?: string
  company_email?: string
  message?: string
}

const QuotePortalLinkEmail = ({
  customer_first_name,
  quote_number,
  amount_total_formatted,
  deposit_formatted,
  portal_url,
  company_name,
  company_email,
  message,
}: QuotePortalLinkProps) => (
  <Html lang="en" dir="ltr">
    <Head />
    <Preview>Quote {quote_number ? `#${quote_number}` : ''} from {company_name || ''}</Preview>
    <Body style={main}>
      <Container style={container}>
        <Heading style={h1}>Quote from {company_name || 'us'}</Heading>

        <Section style={amountBox}>
          <Text style={amountLabel}>QUOTE TOTAL</Text>
          <Text style={amountValue}>{amount_total_formatted || ''}</Text>
          {deposit_formatted && (
            <Text style={amountDue}>Deposit due to get started: {deposit_formatted}</Text>
          )}
        </Section>

        <Section style={{ textAlign: 'center', margin: '24px 0' }}>
          <Button href={portal_url} style={button}>
            View Quote
          </Button>
        </Section>

        <Text style={text}>Hi {customer_first_name || 'there'},</Text>
        {message
          ? message.split('\n').filter(Boolean).map((line, i) => (
              <Text key={i} style={text}>{line}</Text>
            ))
          : (
            <>
              <Text style={text}>Thank you for asking us to quote on your project.</Text>
              <Text style={text}>
                Your quote total is {amount_total_formatted || ''}. You can review, approve
                {deposit_formatted ? ' and pay the deposit' : ''} using the button above.
              </Text>
            </>
          )}
        {company_email && (
          <Text style={text}>
            Questions? Reach us at{' '}
            <Link href={`mailto:${company_email}`} style={link}>{company_email}</Link>.
          </Text>
        )}

        <Hr style={hr} />
        <Text style={footer}>
          You can view this quote anytime in your client portal:&nbsp;
          <Link href={portal_url} style={link}>{portal_url}</Link>
        </Text>
      </Container>
    </Body>
  </Html>
)

export const template = {
  component: QuotePortalLinkEmail,
  subject: (d: Record<string, any>) =>
    d?.custom_subject ||
    `Quote${d?.quote_number ? ` #${d.quote_number}` : ''} from ${d?.company_name || ''}`,
  displayName: 'Quote with portal link',
  previewData: {
    customer_first_name: 'Joe',
    quote_number: '1042',
    amount_total_formatted: '$1,250.00',
    deposit_formatted: '$250.00',
    portal_url: 'https://example.com/portal/abc123?quote=xyz',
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