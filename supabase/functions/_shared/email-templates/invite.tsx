/// <reference types="npm:@types/react@18.3.1" />

import * as React from 'npm:react@18.3.1'

import {
  Body,
  Button,
  Container,
  Head,
  Heading,
  Html,
  Link,
  Preview,
  Section,
  Text,
  Hr,
} from 'npm:@react-email/components@0.0.22'

interface InviteEmailProps {
  siteName: string
  siteUrl: string
  confirmationUrl: string
}

export const InviteEmail = ({
  siteName,
  siteUrl,
  confirmationUrl,
}: InviteEmailProps) => (
  <Html lang="en" dir="ltr">
    <Head />
    <Preview>You've been invited to join {siteName} — your team is waiting!</Preview>
    <Body style={main}>
      <Container style={container}>
        <Section style={headerSection}>
          <Heading style={h1}>Welcome to the Team! 🎉</Heading>
        </Section>

        <Text style={text}>
          Great news — you've been invited to join{' '}
          <Link href={siteUrl} style={link}>
            <strong>{siteName}</strong>
          </Link>
          , the app your team uses to manage routes, pools, and customers.
        </Text>

        <Text style={text}>
          Click the button below to set up your password and activate your account:
        </Text>

        <Section style={buttonContainer}>
          <Button style={button} href={confirmationUrl}>
            Accept Invitation & Set Password
          </Button>
        </Section>

        <Hr style={hr} />

        <Section style={stepsSection}>
          <Heading style={h2}>Getting Started</Heading>
          <Text style={stepText}>
            <strong>1.</strong> Click the button above to create your password{'\n'}
          </Text>
          <Text style={stepText}>
            <strong>2.</strong> Log in at{' '}
            <Link href={siteUrl} style={link}>{siteUrl}</Link>
          </Text>
          <Text style={stepText}>
            <strong>3.</strong> Check your route and start servicing pools!
          </Text>
        </Section>

        <Hr style={hr} />

        <Text style={footer}>
          If you weren't expecting this invitation, you can safely ignore this email.
          This link will expire in 24 hours.
        </Text>
      </Container>
    </Body>
  </Html>
)

export default InviteEmail

const main = {
  backgroundColor: '#ffffff',
  fontFamily: "'Plus Jakarta Sans', Arial, sans-serif",
}
const container = {
  padding: '32px 24px',
  maxWidth: '480px',
  margin: '0 auto',
}
const headerSection = {
  marginBottom: '24px',
}
const h1 = {
  fontSize: '24px',
  fontWeight: 'bold' as const,
  color: 'hsl(215, 65%, 28%)',
  margin: '0 0 8px',
}
const h2 = {
  fontSize: '16px',
  fontWeight: '600' as const,
  color: 'hsl(220, 30%, 10%)',
  margin: '0 0 12px',
}
const text = {
  fontSize: '15px',
  color: 'hsl(215, 15%, 46%)',
  lineHeight: '1.6',
  margin: '0 0 16px',
}
const stepText = {
  fontSize: '14px',
  color: 'hsl(215, 15%, 46%)',
  lineHeight: '1.6',
  margin: '0 0 8px',
}
const link = {
  color: 'hsl(215, 65%, 28%)',
  textDecoration: 'underline',
}
const buttonContainer = {
  textAlign: 'center' as const,
  margin: '24px 0',
}
const button = {
  backgroundColor: 'hsl(215, 65%, 28%)',
  color: '#ffffff',
  fontSize: '15px',
  fontWeight: '600' as const,
  borderRadius: '0.75rem',
  padding: '14px 28px',
  textDecoration: 'none',
}
const hr = {
  borderColor: 'hsl(216, 18%, 87%)',
  margin: '24px 0',
}
const stepsSection = {
  margin: '0',
}
const footer = {
  fontSize: '12px',
  color: '#999999',
  margin: '0',
  lineHeight: '1.5',
}
