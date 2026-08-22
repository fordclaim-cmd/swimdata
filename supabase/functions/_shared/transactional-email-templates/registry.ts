/// <reference types="npm:@types/react@18.3.1" />
import * as React from 'npm:react@18.3.1'

export interface TemplateEntry {
  component: React.ComponentType<any>
  subject: string | ((data: Record<string, any>) => string)
  to?: string
  displayName?: string
  previewData?: Record<string, any>
}

import { template as visitReport } from './visit-report.tsx'
import { template as invoicePortalLink } from './invoice-portal-link.tsx'
import { template as quotePortalLink } from './quote-portal-link.tsx'
import { internalTemplate as paymentNotificationInternal, receiptTemplate as paymentReceipt } from './payment-notifications.tsx'
import { missedVisitsTemplate } from './missed-visits.tsx'
import { template as autopayLink } from './autopay-link.tsx'

export const TEMPLATES: Record<string, TemplateEntry> = {
  'visit-report': visitReport,
  'invoice-portal-link': invoicePortalLink,
  'quote-portal-link': quotePortalLink,
  'payment-notification-internal': paymentNotificationInternal,
  'payment-receipt': paymentReceipt,
  'missed-visits-internal': missedVisitsTemplate,
  'autopay-link': autopayLink,
}