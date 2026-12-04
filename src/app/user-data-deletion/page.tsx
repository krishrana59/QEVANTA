import Link from "next/link";
import { LegalContact, LegalOperator, LegalPage } from "@/components/legal-page";

export const metadata = { title: "User Data Deletion" };

export default function Page() {
  return (
    <LegalPage title="User Data Deletion">
      <p>Use these steps to request removal of personal data associated with a Qevanta queue visit, service order or account.</p>

      <h2>Records held by a business</h2>
      <ol>
        <li>Find the business in <Link href="/discover/">Discover</Link> or open its public Qevanta page. Use the contact details shown on that page to reach the business directly.</li>
        <li>Ask the business to review your data deletion request. Provide the order reference or queue details, describe what you want removed, and give a way to contact you privately.</li>
        <li>The business may ask for information to verify that the record belongs to you. Never share your sign-in code, UPI PIN or full bank details.</li>
      </ol>

      <h2>Qevanta accounts and platform records</h2>
      <ol>
        <li>Email <LegalContact subject="Qevanta data deletion request" /> with the subject <strong>Qevanta data deletion request</strong>. Say whether you want your entire Qevanta account deleted or only specific data, such as a WhatsApp verification record or notification history.</li>
        <li>Send the request from your Qevanta sign-in email if you can. If you booked as a guest or no longer have access to that inbox, explain this and include the relevant business name and an order or queue reference if available.</li>
        <li>Qevanta may request limited additional information to verify your identity and authority before acting. Do not send passwords, one-time codes, UPI PINs, full bank details or identity documents in your initial email.</li>
      </ol>
      <p>Krish Rana reviews platform requests by email. Deletion is handled manually. Closing a sign-in account is separate from reviewing related orders, payment records, queue history and messaging records. This page provides instructions for submitting a request.</p>

      <h2>Opting out and record retention</h2>
      <p>To stop WhatsApp updates, reply <strong>STOP</strong> or turn off WhatsApp in the business’s notification preferences under <Link href="/orders/">Orders</Link>. Opting out does not delete an account, an order or a message already delivered.</p>
      <p>Some records may need to be retained to meet applicable legal requirements or to complete a transaction or resolve a dispute. Records in recovery backups, where they exist, follow the applicable backup lifecycle. Separately held copies can be addressed with the business, payment provider or WhatsApp that holds them. See the <Link href="/privacy-policy/">Privacy Policy</Link> for the types of information involved.</p>
      <LegalOperator />
    </LegalPage>
  );
}
