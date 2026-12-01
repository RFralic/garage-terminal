// signin-email.js: the "sign in to Garage Terminal" email (no Firebase imports, so it can be
// previewed and tested on its own). Sent by signInLink in signin.js (functions) through Resend,
// from Garage Terminal <noreply@garageterminal.com>; replies go to support@garageterminal.com.
// Same look as the other Garage Terminal emails: dark header, one big button.

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FONT = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;";

/** { subject, html, text } for a sign-in link sent to `email`. */
export function renderSignInEmail({ link, email, siteUrl = 'https://garageterminal.com' }) {
  const subject = 'Your Garage Terminal sign-in link';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#eef0ec">
<div style="display:none;max-height:0;overflow:hidden">Tap the button to sign in to Garage Terminal. The link works once.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef0ec"><tr><td align="center" style="padding:20px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td style="background:#15191c;padding:24px 28px 22px;${FONT}">
<div style="font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#9fd8b4">&gt;_ Garage Terminal</div>
<div style="margin-top:8px;font-size:26px;font-weight:700;color:#ffffff">Sign in to Garage Terminal</div>
</td></tr>
<tr><td style="padding:24px 28px 8px;${FONT}color:#15191c">
<p style="margin:0 0 18px;font-size:16px;line-height:1.5">Tap the button to sign in as <b>${esc(email)}</b>.</p>
<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="border-radius:10px;background:#e07a3c">
<a href="${esc(link)}" style="display:inline-block;padding:15px 30px;${FONT}font-size:17px;font-weight:700;color:#1a0f06;text-decoration:none;border-radius:10px">Sign in</a>
</td></tr></table>
<p style="margin:18px 0 0;font-size:14px;line-height:1.5;color:#5a6360">The link works once. Open it on the phone or computer where you asked for it, and you'll stay signed in there.</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:18px"><tr><td style="background:#f3f6f2;border-left:4px solid #17703d;border-radius:8px;padding:12px 14px;${FONT}font-size:14px;line-height:1.5;color:#15191c">
<b>Rather use a password?</b> Once you're in, open <b>Settings (⚙) → Account → Set a password</b>. Next time, choose <b>Sign in with a password</b> instead of waiting for an email.
</td></tr></table>
</td></tr>
<tr><td style="padding:18px 28px 24px;${FONT}font-size:13px;line-height:1.6;color:#5a6360">
<div style="border-top:1px solid #e2e5e1;padding-top:16px">Didn't ask to sign in? You can ignore this email. Don't forward it: the link signs in whoever opens it.<br>
Questions? Reply to this email or write to <a href="mailto:support@garageterminal.com" style="color:#17703d">support@garageterminal.com</a>.</div>
<div style="margin-top:12px;font-size:12px;color:#8a938d;word-break:break-all">Button not working? Copy this into your browser:<br>${esc(link)}</div>
<div style="margin-top:12px;font-size:12px;color:#8a938d"><a href="${esc(siteUrl)}" style="color:#8a938d">garageterminal.com</a></div>
</td></tr>
</table></td></tr></table></body></html>`;
  const text = `SIGN IN TO GARAGE TERMINAL

Open this link to sign in as ${email}:
${link}

The link works once. Open it on the phone or computer where you asked for it, and you'll stay signed in there.

Rather use a password? Once you're in, open Settings (gear) > Account > Set a password. Next time, choose "Sign in with a password" instead of waiting for an email.

Didn't ask to sign in? You can ignore this email. Don't forward it: the link signs in whoever opens it.
Questions? Reply to this email or write to support@garageterminal.com.

garageterminal.com`;
  return { subject, html, text };
}
