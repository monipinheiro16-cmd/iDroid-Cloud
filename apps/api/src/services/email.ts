import nodemailer from "nodemailer";

export async function sendMail(to: string, subject: string, text: string, html: string) {
  if (!process.env.SMTP_HOST) {
    console.warn("[email] SMTP is not configured; message delivery was skipped");
    return false;
  }
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined
  });
  try {
    await transport.sendMail({ from: process.env.EMAIL_FROM || "iDroid Cloud <no-reply@localhost>", to, subject, text, html });
    return true;
  } catch (error) {
    console.error("[email] delivery failed", { name: error instanceof Error ? error.name : "UnknownError" });
    return false;
  }
}
