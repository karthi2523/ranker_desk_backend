import nodemailer from 'nodemailer';
import 'dotenv/config';

function smtpConfig() {
    const host = (process.env.SMTP_HOST || 'smtp.gmail.com').trim().toLowerCase();
    const port = Number(process.env.SMTP_PORT || 465);
    const flag = process.env.SMTP_SECURE?.trim().toLowerCase() || String(port === 465);
    const secure = flag === 'true';
    const user = (process.env.SMTP_USER ?? process.env.EMAIL_USER)?.trim();
    const password = process.env.SMTP_PASSWORD ?? process.env.EMAIL_PASS;
    const pass = host === 'smtp.gmail.com' ? password?.replace(/\s/g, '') : password;
    if (!user || !pass || !Number.isInteger(port) || port < 1 || port > 65535 ||
        !['true', 'false'].includes(flag) || (port === 587 && secure) || (port === 465 && !secure)) {
        return null;
    }
    return {
        host, port, secure, requireTLS: !secure, auth: { user, pass },
        connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 10000
    };
}

export const isEmailConfigured = () => smtpConfig() !== null;

function mailClient() {
    const config = smtpConfig();
    if (!config) throw new Error('Email delivery failed');
    return { transporter: nodemailer.createTransport(config), sender: config.auth.user };
}

/**
 * Sends a verification OTP to the user's email.
 */
export async function sendOtpEmail(email: string, otp: string) {
    const { transporter, sender } = mailClient();

    const mailOptions = {
        from: `"All Gov Alerts" <${sender}>`,
        to: email,
        replyTo: sender,
        subject: 'Verify your account - All Gov Alerts',
        text: `Your verification code is: ${otp}. This code will expire in 10 minutes.`,
        html: `
            <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 8px;">
                <h2 style="color: #4f46e5; text-align: center;">All Gov Alerts</h2>
                <p>Hello,</p>
                <p>Use this six-digit code to complete your request:</p>
                <div style="background-color: #f8fafc; padding: 20px; text-align: center; font-size: 32px; font-weight: bold; letter-spacing: 5px; color: #1e293b; margin: 20px 0; border-radius: 8px; border: 1px solid #e2e8f0;">
                    ${otp}
                </div>
                <p style="color: #64748b; font-size: 14px;">This code will expire in 10 minutes. If you didn't request this, please ignore this email.</p>
                <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 20px 0;" />
                <p style="color: #94a3b8; font-size: 12px; text-align: center;">© 2026 All Gov Alerts. Secure Study Platform.</p>
            </div>
        `,
    };

    try {
        const result = await transporter.sendMail(mailOptions);
        if (!result.accepted.length) throw new Error('Email delivery failed');
    } catch (error) {
        throw new Error('Email delivery failed');
    }
}

/**
 * Sends a premium invoice email to the user after a material purchase.
 */
const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function sendInvoiceEmail(
    email: string,
    userName: string,
    orderId: string,
    itemTitle: string,
    amount: number,
    date: Date
) {
    if (!isEmailConfigured()) {
        console.warn('Invoice delivery unavailable');
        return;
    }
    const { transporter, sender } = mailClient();

    const formattedDate = new Intl.DateTimeFormat('en-IN', {
        dateStyle: 'long',
        timeStyle: 'short'
    }).format(date);

    const mailOptions = {
        from: `"All Gov Alerts Payments" <${sender}>`,
        to: email,
        subject: `Invoice for ${itemTitle} - All Gov Alerts`,
        html: `
            <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.1); border: 1px solid #e2e8f0;">
                <!-- Header -->
                <div style="background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%); padding: 40px 20px; text-align: center;">
                    <h1 style="color: #ffffff; margin: 0; font-size: 28px; font-weight: 800; letter-spacing: -1px;">ALL GOV ALERTS</h1>
                    <p style="color: rgba(255,255,255,0.8); margin: 10px 0 0 0; font-size: 14px; font-weight: 600; text-transform: uppercase; letter-spacing: 2px;">Official Purchase Receipt</p>
                </div>

                <!-- Content -->
                <div style="padding: 40px;">
                    <h2 style="color: #1e293b; margin: 0 0 20px 0; font-size: 20px;">Thank you for your purchase, ${escapeHtml(userName)}!</h2>
                    <p style="color: #64748b; font-size: 16px; line-height: 1.6; margin-bottom: 30px;">
                        Your order has been confirmed successfully. You can now access your material in the secure vault.
                    </p>

                    <!-- Invoice Details Table -->
                    <div style="background-color: #f8fafc; border-radius: 12px; padding: 25px; border: 1px solid #f1f5f9;">
                        <table style="width: 100%; border-collapse: collapse;">
                            <tr>
                                <td style="padding-bottom: 15px; color: #94a3b8; font-size: 12px; font-weight: 700; text-transform: uppercase;">Order ID</td>
                                <td style="padding-bottom: 15px; text-align: right; color: #334155; font-size: 14px; font-weight: 600;">#${orderId.substring(0, 8).toUpperCase()}</td>
                            </tr>
                            <tr>
                                <td style="padding-bottom: 15px; color: #94a3b8; font-size: 12px; font-weight: 700; text-transform: uppercase;">Date</td>
                                <td style="padding-bottom: 15px; text-align: right; color: #334155; font-size: 14px; font-weight: 600;">${formattedDate}</td>
                            </tr>
                            <tr>
                                <td style="padding: 15px 0; border-top: 1px solid #e2e8f0; color: #1e293b; font-size: 16px; font-weight: 700;">${escapeHtml(itemTitle)}</td>
                                <td style="padding: 15px 0; border-top: 1px solid #e2e8f0; text-align: right; color: #4f46e5; font-size: 18px; font-weight: 800;">₹${amount.toFixed(2)}</td>
                            </tr>
                        </table>
                    </div>

                    <!-- CTA -->
                    <div style="text-align: center; margin-top: 40px;">
                        <a href="https://allgovalerts.com/dashboard/materials" style="display: inline-block; background-color: #4f46e5; color: #ffffff; padding: 16px 32px; border-radius: 12px; text-decoration: none; font-weight: 700; font-size: 16px; box-shadow: 0 4px 12px rgba(79, 70, 229, 0.3);">Access Your Materials</a>
                    </div>
                </div>

                <!-- Footer -->
                <div style="background-color: #f8fafc; padding: 30px; text-align: center; border-top: 1px solid #e2e8f0;">
                    <p style="color: #94a3b8; font-size: 12px; margin: 0;">This is a system-generated invoice for your secure purchase.</p>
                    <p style="color: #94a3b8; font-size: 12px; margin: 5px 0 0 0;">© 2026 All Gov Alerts Platform. All rights reserved.</p>
                    <div style="margin-top: 15px;">
                        <a href="#" style="color: #64748b; text-decoration: none; font-size: 12px; margin: 0 10px;">Privacy Policy</a>
                        <a href="#" style="color: #64748b; text-decoration: none; font-size: 12px; margin: 0 10px;">Terms of Service</a>
                    </div>
                </div>
            </div>
        `,
    };

    try {
        await transporter.sendMail(mailOptions);
    } catch (error) {
        console.error('Invoice delivery failed');
    }
}
