ALTER TABLE public.company_settings
ADD COLUMN subscription_email_template text DEFAULT 'Hi {customer_name},

Here is your secure link to enroll in monthly billing for your pool service at {location_name}:

{checkout_link}

Click the link above to set up your payment method. If you have any questions, feel free to reach out.

Thank you!';