const { Resend } = require('resend');

const sendEmail = async ({ to, subject, html, text = undefined }) => {
  const fromInfo = process.env.EMAIL_FROM || 'Nova Eye Care <info@novaeyecareservice.com>';

  if (!process.env.RESEND_API_KEY) {
    console.warn('Resend API key not configured. Email not sent:', subject);
    return;
  }

  // Create text fallback from HTML if not provided
  const textPart = text || html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

  try {
    const resend = new Resend(process.env.RESEND_API_KEY);
    const result = await resend.emails.send({
      from: fromInfo,
      to: [to],
      subject: subject,
      html: html,
      text: textPart
    });

    return result;
  } catch (err) {
    console.error('Error sending email via Resend:', err);
    throw err;
  }
};

module.exports = { sendEmail };
