import Link from "next/link";
import { LegalContact, LegalOperator, LegalPage } from "@/components/legal-page";

export const metadata = { title: "Privacy Policy" };

export default function Page() {
  return (
    <LegalPage title="Privacy Policy">
      <p>Qevanta helps businesses manage queues and service orders and lets customers track their visits and orders.</p>

      <h2>Information used and why</h2>
      <ul>
        <li><strong>Accounts and sign-in.</strong> Supabase Auth uses your email address to send a one-time sign-in code. Qevanta uses account and session information to identify you and control access to workspaces and private records. Your browser stores your session and theme preference. Where enabled, Cloudflare Turnstile helps protect sign-in from abuse.</li>
        <li><strong>Business profiles and queues.</strong> Qevanta stores business details, including information the business supplies for its public profile. If you join a queue, it uses details such as your name, phone number, chosen service, and queue status to book and manage your visit.</li>
        <li><strong>Service orders and payments.</strong> A business can enter customer details, order instructions, delivery dates, status and payment information, including an optional UPI transaction reference. The business uses these records to fulfil the order and reconcile payments. Private order information requires verification. If prompted, a signed-in customer can link the phone recorded on their order by sending a prepared verification message from that WhatsApp account.</li>
        <li><strong>Messaging.</strong> Qevanta records notification preferences, consent and opt-outs. When the business records permission for an order, Qevanta stores who recorded it, how permission was given and when. For WhatsApp features, Meta processes the number, verification message or template data needed for the interaction. Qevanta processes relevant replies and delivery status events.</li>
      </ul>

      <h2>Who can access the information</h2>
      <p>Authorized users of the relevant business can access records needed to manage that business. Verified customers can access their own private order information. Qevanta uses hosting, database and email delivery services to operate the website and send sign-in codes. WhatsApp interactions are also subject to WhatsApp’s privacy terms.</p>

      <h2>WhatsApp consent and choices</h2>
      <p>WhatsApp updates are optional. A verified customer can opt in for a business, or a business can record explicit permission for a specific order. Verification alone does not opt you in. When live delivery is available, eligible updates use approved templates. Turn off WhatsApp for the business in <Link href="/orders/">Orders</Link> under <strong>Notifications &amp; reminders</strong>, or reply <strong>STOP</strong> to Qevanta on WhatsApp. You can continue tracking your order after opting out.</p>

      <h2>Retention and your choices</h2>
      <p>Account, queue, order, payment, consent and delivery records may remain stored after an order closes, you sign out or you opt out of messaging. Retention depends on the type of record, the purpose it still serves and applicable legal obligations. Where recovery backups contain personal data, those copies are handled separately from live records. See <Link href="/user-data-deletion/">User Data Deletion</Link> for the available request route and its limits.</p>
      <h2>Privacy requests and complaints</h2>
      <p>Email <LegalContact subject="Qevanta privacy complaint" /> to raise a privacy complaint or request access, correction, updating or erasure of personal data, subject to applicable Indian law. Use the subject <strong>Qevanta privacy complaint</strong> for a complaint or <strong>Qevanta privacy request</strong> for a rights request. Describe the issue, the records or business involved, and what you would like Qevanta to do.</p>
      <p>If you have a Qevanta account, write from the email address you use to sign in. If you cannot use that address or booked as a guest, say so and include an order or queue reference if available. Qevanta may ask for limited additional information to verify your identity before disclosing or changing personal data. Keep one-time codes, passwords, full bank details, and identity documents out of your initial email. For deletion, follow the <Link href="/user-data-deletion/">User Data Deletion</Link> instructions.</p>
      <LegalOperator />
    </LegalPage>
  );
}
