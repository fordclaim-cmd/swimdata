/// <reference types="npm:@types/react@18.3.1" />
import * as React from 'npm:react@18.3.1'
import {
  Body, Button, Container, Head, Heading, Hr, Html,
  Link, Preview, Section, Text,
} from 'npm:@react-email/components@0.0.22'
import type { TemplateEntry } from './registry.ts'

interface AutopayLinkProps {
  customer_first_name?: string
  checkout_url?: string
  card_checkout_url?: string | null
  ach_checkout_url?: string | null
  ach_discount_pct?: number
  ach_total_formatted?: string
  total_formatted?: string
  items?: { name: string; amount_formatted: string }[]
  company_name?: string
  company_email?: string
  message?: string
}

const ACH_NOTE =
  'You will review and accept the bank debit authorization on the secure page, and our payment processor emails you a copy for your records. Most banks verify instantly; if yours does not, two small test deposits arrive in 1-2 business days and you finish there.'


const AutopayLinkEmail = ({
  customer_first_name,
  checkout_url,
  card_checkout_url,
  ach_checkout_url,
  ach_discount_pct = 0,
  ach_total_formatted,
  total_formatted,
  items = [],
  company_name,
  company_email,
  message,
}: AutopayLinkProps) => {
  const cardUrl = card_checkout_url || (ach_checkout_url ? null : checkout_url)
  const achUrl = ach_checkout_url || null
  const bothOptions = Boolean(cardUrl && achUrl)
  const fallbackUrl = cardUrl || achUrl || checkout_url

  return (
  <Html lang="en" dir="ltr">
    <Head />
    <Preview>Set up autopay with {company_name || 'us'}</Preview>
    <Body style={main}>
      <Container style={container}>
        <Heading style={h1}>Set up autopay with {company_name || 'us'}</Heading>

        {!bothOptions && (
          <Section style={amountBox}>
            <Text style={amountLabel}>MONTHLY TOTAL</Text>
            <Text style={amountValue}>{(achUrl && !cardUrl ? ach_total_formatted : total_formatted) || ''}</Text>
            <Text style={amountDue}>Billed automatically each month</Text>
          </Section>
        )}

        <Text style={text}>Hi {customer_first_name || 'there'},</Text>
        <Text style={text}>
          {message ||
            (bothOptions
              ? 'Choose how you would like to pay each month. Your details are stored safely with our payment processor — we never see the full numbers.'
              : 'Here is a secure link to enroll in monthly autopay. Your card or bank account is stored safely with our payment processor — we never see the full details.')}
        </Text>

        {bothOptions ? (
          <>
            <Section style={optionBox}>
              <Text style={optionTitle}>
                Bank account (ACH){ach_discount_pct > 0 ? ` — save ${ach_discount_pct}%` : ''}
              </Text>
              <Text style={optionAmount}>{ach_total_formatted}/mo</Text>
              <Button href={achUrl!} style={button}>Enroll with bank account</Button>
              <Text style={fineprint}>{ACH_NOTE}</Text>
            </Section>
            <Section style={optionBox}>
              <Text style={optionTitle}>Credit or debit card</Text>
              <Text style={optionAmount}>{total_formatted}/mo</Text>
              <Button href={cardUrl!} style={buttonOutline}>Enroll with card</Button>
            </Section>
          </>
        ) : (
          <Section style={{ textAlign: 'center', margin: '24px 0' }}>
            <Button href={fallbackUrl} style={button}>
              Enroll in Autopay
            </Button>
            {achUrl && !cardUrl && <Text style={fineprint}>{ACH_NOTE}</Text>}
          </Section>
        )}

        {items.length > 0 && (
          <Section style={{ margin: '0 0 14px' }}>
            <Text style={{ ...text, fontWeight: 'bold', margin: '0 0 6px' }}>Your plan</Text>
            {items.map((it, i) => (
              <Text key={i} style={lineItem}>
                {it.name} — {it.amount_formatted}/mo
              </Text>
            ))}
          </Section>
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
          If the button does not work, copy and paste this link:&nbsp;
          <Link href={fallbackUrl} style={link}>{fallbackUrl}</Link>
        </Text>
      </Container>
    </Body>
  </Html>
  )
}

export const template = {
  component: AutopayLinkEmail,
  subject: (d: Record<string, any>) =>
    `Set up autopay with ${d?.company_name || 'us'}`,
  displayName: 'Autopay enrollment link',
  previewData: {
    customer_first_name: 'Matt',
    checkout_url: 'https://buy.stripe.com/test_123',
    card_checkout_url: 'https://buy.stripe.com/test_card',
    ach_checkout_url: 'https://buy.stripe.com/test_ach',
    ach_discount_pct: 2,
    ach_total_formatted: '$147.00',
    total_formatted: '$150.00',
    items: [{ name: 'Pool Cleaning - Weekly', amount_formatted: '$150.00' }],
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
const lineItem = { fontSize: '14px', color: '#334155', margin: '0 0 4px' }
const link = { color: '#0f172a', textDecoration: 'underline' }
const hr = { borderTop: '1px solid #e2e8f0', margin: '24px 0 16px' }
const footer = { fontSize: '11px', color: '#94a3b8', margin: 0 }
const fineprint = { fontSize: '11px', color: '#64748b', lineHeight: '1.5', margin: '10px 0 0', textAlign: 'left' as const }
const optionBox = {
  textAlign: 'center' as const,
  border: '1px solid #e2e8f0',
  borderRadius: '8px',
  padding: '16px',
  margin: '0 0 12px',
}
const optionTitle = { fontSize: '13px', fontWeight: 'bold', color: '#0f172a', margin: '0 0 2px' }
const optionAmount = { fontSize: '24px', fontWeight: 'bold', color: '#0f172a', margin: '0 0 12px' }
const buttonOutline = {
  backgroundColor: '#ffffff',
  color: '#0f172a',
  padding: '11px 23px',
  borderRadius: '6px',
  border: '1px solid #0f172a',
  textDecoration: 'none',
  fontWeight: 'bold',
  display: 'inline-block',
  fontSize: '15px',
}
