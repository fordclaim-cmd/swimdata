/// <reference types="npm:@types/react@18.3.1" />
import * as React from 'npm:react@18.3.1'
import {
  Body, Container, Head, Heading, Hr, Html, Preview, Section, Text,
} from 'npm:@react-email/components@0.0.22'
import type { TemplateEntry } from './registry.ts'

interface InternalProps {
  company_name?: string
  customer_name?: string
  amount_formatted?: string
  reference?: string
  payment_type?: string
}

const InternalNotification = ({
  company_name, customer_name, amount_formatted, reference, payment_type,
}: InternalProps) => (
  <Html lang="en" dir="ltr">
    <Head />
    <Preview>Payment received {amount_formatted || ''}</Preview>
    <Body style={main}>
      <Container style={container}>
        <Heading style={h1}>Payment received</Heading>
        <Section style={amountBox}>
          <Text style={amountLabel}>{(payment_type || 'PAYMENT').toUpperCase()}</Text>
          <Text style={amountValue}>{amount_formatted || ''}</Text>
        </Section>
        <Text style={text}>Customer: {customer_name || 'Unknown'}</Text>
        {reference && <Text style={text}>Reference: {reference}</Text>}
        <Hr style={hr} />
        <Text style={footer}>{company_name || ''}</Text>
      </Container>
    </Body>
  </Html>
)

export const internalTemplate = {
  component: InternalNotification,
  subject: (d: Record<string, any>) =>
    `Payment received: ${d?.amount_formatted || ''}${d?.customer_name ? ` — ${d.customer_name}` : ''}`,
  displayName: 'Internal payment notification',
  previewData: {
    company_name: "Florida's Best Pools",
    customer_name: 'Jane Doe',
    amount_formatted: '$250.00',
    reference: 'INV-1234',
    payment_type: 'Invoice payment',
  },
} satisfies TemplateEntry

interface ReceiptProps {
  company_name?: string
  company_email?: string
  customer_first_name?: string
  amount_formatted?: string
  reference?: string
  payment_type?: string
  /**
   * Optional note composed by the sender on the Collect Payment / Collect
   * Deposit screen. PLAIN TEXT ONLY, on purpose: it is rendered through
   * React Email like any other prop, so markup in it is escaped rather than
   * interpreted. This is the whole reason those screens no longer build their
   * own HTML and enqueue it themselves.
   */
  message?: string
}

const CustomerReceipt = ({
  company_name, company_email, customer_first_name, amount_formatted, reference, payment_type,
  message,
}: ReceiptProps) => (
  <Html lang="en" dir="ltr">
    <Head />
    <Preview>Your payment receipt from {company_name || ''}</Preview>
    <Body style={main}>
      <Container style={container}>
        <Heading style={h1}>Thank you for your payment</Heading>
        <Section style={amountBox}>
          <Text style={amountLabel}>AMOUNT PAID</Text>
          <Text style={amountValue}>{amount_formatted || ''}</Text>
        </Section>
        {message ? (
          <Text style={{ ...text, whiteSpace: 'pre-line' }}>{message}</Text>
        ) : (
          <>
            <Text style={text}>Hi {customer_first_name || 'there'},</Text>
            <Text style={text}>
              We've received your {payment_type || 'payment'}
              {reference ? ` for ${reference}` : ''}. This email confirms your payment.
            </Text>
          </>
        )}
        {company_email && (
          <Text style={text}>Questions? Reach us at {company_email}.</Text>
        )}
        <Hr style={hr} />
        <Text style={footer}>{company_name || ''}</Text>
      </Container>
    </Body>
  </Html>
)

export const receiptTemplate = {
  component: CustomerReceipt,
  // subject_override lets send-payment-receipt carry the subject the sender
  // typed on the Collect screen. Already flattened and length-capped there;
  // capped again here so the template is safe for any caller of it.
  subject: (d: Record<string, any>) =>
    typeof d?.subject_override === 'string' && d.subject_override.trim()
      ? d.subject_override.trim().slice(0, 200)
      : `Payment receipt${d?.reference ? ` — ${d.reference}` : ''}`,
  displayName: 'Customer payment receipt',
  previewData: {
    company_name: "Florida's Best Pools",
    company_email: 'info@floridasbestpools.com',
    customer_first_name: 'Jane',
    amount_formatted: '$250.00',
    reference: 'INV-1234',
    payment_type: 'invoice payment',
  },
} satisfies TemplateEntry

const main = { backgroundColor: '#ffffff', fontFamily: 'Arial, sans-serif' }
const container = { padding: '28px 28px', maxWidth: '560px', margin: '0 auto' }
const h1 = { fontSize: '20px', fontWeight: 'bold', color: '#0f172a', margin: '0 0 18px', textAlign: 'center' as const }
const amountBox = { textAlign: 'center' as const, margin: '12px 0 4px' }
const amountLabel = { fontSize: '11px', letterSpacing: '0.08em', color: '#64748b', margin: 0 }
const amountValue = { fontSize: '34px', fontWeight: 'bold', color: '#0f172a', margin: '4px 0 0' }
const text = { fontSize: '14px', color: '#334155', lineHeight: '1.55', margin: '0 0 14px' }
const hr = { borderTop: '1px solid #e2e8f0', margin: '24px 0 16px' }
const footer = { fontSize: '11px', color: '#94a3b8', margin: 0 }