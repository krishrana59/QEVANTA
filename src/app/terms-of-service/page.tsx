import Link from "next/link";
import { LegalContact, LegalOperator, LegalPage } from "@/components/legal-page";

export const metadata = { title: "Terms of Service" };

export default function Page() {
  return (
    <LegalPage title="Terms of Service">
      <p>These terms apply when you use Qevanta to manage a business workspace, join a queue, or track a service order.</p>

      <h2>Accounts and appropriate use</h2>
      <p>Use accurate details and access only accounts, workspaces and orders you are authorized to use. Keep your one-time sign-in codes private. Do not impersonate others, attempt to bypass verification or access controls, or use Qevanta to send unsolicited messages.</p>

      <h2>Services, orders and payments</h2>
      <p>The business you choose handles its services, prices, fulfilment, changes and refunds. Queue positions and delivery dates are estimates and can change. If a business offers a UPI payment option, follow its payment instructions. A payment submitted for review remains unconfirmed until the business verifies it. Contact the business about a booking, order, payment or service dispute.</p>

      <h2>Responsibilities for businesses</h2>
      <p>Keep your public business details and order status accurate. Collect only information you need for the service and protect customer records. Give customers the relevant privacy information and obtain their permission before enabling WhatsApp updates. Record order-specific consent only when the customer has agreed. Respect withdrawals and opt-out requests wherever you receive them.</p>

      <h2>Messaging and service availability</h2>
      <p>WhatsApp delivery depends on customer consent, business settings and provider availability. Check your queue or order page for updates. See the <Link href="/privacy-policy/">Privacy Policy</Link> for information about authentication, service data, messaging and opt-outs.</p>

      <h2>Support and privacy requests</h2>
      <p>For Qevanta support, privacy complaints, or account or data deletion requests, email <LegalContact />. Describe the request and write from your sign-in email if possible. Qevanta may verify your identity before acting on a request involving personal data. See the <Link href="/privacy-policy/">Privacy Policy</Link> and <Link href="/user-data-deletion/">User Data Deletion</Link> page for what to include.</p>

      <h2>Applicable rights</h2>
      <p>These terms do not limit consumer or privacy rights that cannot be waived under applicable Indian law.</p>
      <LegalOperator />
    </LegalPage>
  );
}
