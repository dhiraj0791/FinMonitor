"""Sending the registration verification code by SMTP (stdlib smtplib, no extra dependency).

The email is a branded HTML message (with a plain-text alternative for clients that do not show HTML).
SMTP_HOST empty means "not configured": development and test only LOG the code on the server so the
flow can be tried without a mail account; production refuses to start without SMTP_HOST.
"""

import html
import logging
import smtplib
import ssl
from datetime import datetime, timezone
from email.message import EmailMessage
from pathlib import Path

from app.core.config import get_settings
from app.core.errors import ServiceUnavailableError

log = logging.getLogger(__name__)

LOGO_FILE = Path(__file__).resolve().parents[1] / "assets" / "email-logo.png"   # the logo in a white circle
LOGO_CID = "finmonitor-logo"        # the <img src="cid:..."> the HTML uses for the logo attached inside the email

# The app's own colours (the same palette as the sign-in screen and sidebar).
INK = "#020617"        # near-black navy: header, code, buttons
TEXT = "#0f172a"
MUTED = "#475569"
SOFT = "#94a3b8"
LINE = "#e2e8f0"
PAGE = "#f1f5f9"
PANEL = "#f8fafc"


def verification_html(app_name: str, first_name: str, code: str, minutes: int, logo_src: str = "", kind: str = "signup") -> str:
    """The verification email body. `logo_src` is "cid:..." (the logo attached to the email) or an https URL;
    everything that comes from outside (name, logo address) is HTML-escaped."""
    name, app, logo = html.escape(first_name), html.escape(app_name), html.escape(logo_src, quote=True)
    logo_html = (f'<img src="{logo}" alt="{app}" width="60" height="60" style="display:block;border-radius:50%;'
                 f'max-width:60px;max-height:60px;" class="logo-circle" draggable="false">') if logo_src else ""
    year = datetime.now(timezone.utc).year
    strong = f'<strong style="color:{TEXT};">{app}</strong>'
    if kind == "change":
        title, welcome = "Confirm Your New Email", f"{app} account security"
        intro = f"We received a request to change the email of your {strong} account to this address. Enter the code below to confirm it."
        ignore = "If you didn't ask to change your email, you can safely ignore this message. Nothing will change."
    elif kind == "reset":
        title, welcome = "Reset Your Password", f"{app} account recovery"
        intro = f"We received a request to reset the password of your {strong} account. Enter the code below to choose a new password."
        ignore = "If you didn't ask to reset your password, you can safely ignore this email. Your password will not change."
    else:
        title, welcome = "Verify Your Email", f"Welcome to {app}"
        intro = f"Thank you for signing up with {strong}. To ensure the security of your account, please verify your email address by entering the code below."
        ignore = f"If you didn't attempt to sign up for {app}, you can safely disregard this email. Your email address may have been entered by mistake."
    return f"""<!DOCTYPE html>
<html>
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <style>
        body {{ font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
               background-color: {PAGE}; margin: 0; padding: 0; -webkit-font-smoothing: antialiased; }}
        .wrapper {{ width: 100%; table-layout: fixed; background-color: {PAGE}; padding-bottom: 40px; }}
        .container {{ max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 12px;
                     box-shadow: 0 4px 20px rgba(2, 6, 23, 0.10); overflow: hidden; margin-top: 40px; }}
        .header {{ background-color: {INK}; padding: 30px 40px; color: white; }}
        .header-table {{ width: 100%; border-collapse: collapse; }}
        .logo-cell {{ width: 60px; vertical-align: middle; }}
        .header-text-cell {{ text-align: center; vertical-align: middle; padding-right: 60px; }}
        .header-text h1 {{ margin: 0; font-size: 26px; color: white; font-weight: 700; letter-spacing: -0.5px; line-height: 1.2; }}
        .header-text p {{ margin: 4px 0 0; font-size: 16px; color: rgba(255, 255, 255, 0.85); }}
        .content {{ padding: 40px; }}
        .content p {{ font-size: 16px; line-height: 24px; color: {MUTED}; margin-bottom: 24px; }}
        .otp-container {{ background-color: {PANEL}; border: 1px solid {LINE}; border-radius: 12px; padding: 30px;
                         text-align: center; margin: 30px 0; }}
        .otp-label {{ font-size: 12px; text-transform: uppercase; letter-spacing: 1px; color: {SOFT}; font-weight: 600; margin-bottom: 12px; }}
        .otp-code {{ font-family: 'SF Mono', 'Fira Code', Consolas, monospace; font-size: 42px; font-weight: 800; color: {INK};
                    letter-spacing: 12px; margin: 0; }}
        .footer {{ padding: 30px 40px; background-color: #fcfcfd; border-top: 1px solid {PAGE}; text-align: center; }}
        .footer p {{ font-size: 13px; color: {SOFT}; margin: 0 0 10px; line-height: 20px; }}
        .warning-badge {{ display: inline-block; background-color: #fef3c7; color: #92400e; padding: 6px 12px; border-radius: 6px;
                         font-size: 13px; font-weight: 500; margin-bottom: 20px; }}
    </style>
</head>
<body>
    <div class="wrapper">
        <div class="container">
            <div class="header">
                <table class="header-table">
                    <tr>
                        <td class="logo-cell">{logo_html}</td>
                        <td class="header-text-cell">
                            <div class="header-text">
                                <h1>{title}</h1>
                                <p>{welcome}</p>
                            </div>
                        </td>
                    </tr>
                </table>
            </div>
            <div class="content">
                <p>Hello {name},</p>
                <p>{intro}</p>

                <div class="otp-container">
                    <div class="otp-label">Your Verification Code</div>
                    <div class="otp-code">{html.escape(code)}</div>
                </div>

                <div class="warning-badge">Valid for {minutes} minutes</div>

                <p><strong style="color:{TEXT};">Why am I receiving this?</strong><br>
                This verification step helps us confirm that you own this email address and protects your account from unauthorized access.</p>

                <p><strong style="color:{TEXT};">Didn't request this code?</strong><br>
                {ignore}</p>

                <p>Best regards,<br>
                <strong style="color:{TEXT};">The {app} Team</strong></p>
            </div>
            <div class="footer">
                <p>&copy; {year} {app}. All rights reserved.</p>
                <p>This is an automated system message. Please do not reply to this email.</p>
            </div>
        </div>
    </div>
</body>
</html>
"""


def _message(to: str, first_name: str, code: str, kind: str = "signup") -> EmailMessage:
    s = get_settings()
    msg = EmailMessage()
    msg["Subject"] = {"reset": f"Reset your {s.APP_NAME} password", "change": f"Confirm your new {s.APP_NAME} email"}.get(kind, f"Verify your email address for {s.APP_NAME}")
    msg["From"] = s.SMTP_FROM or s.SMTP_USERNAME or "no-reply@finmonitor.local"
    msg["To"] = to                       # a direct To: header (not Bcc) so it lands in inboxes reliably
    msg.set_content(
        f"Hello {first_name},\n\n"
        f"Your {s.APP_NAME} {'password reset' if kind == 'reset' else 'verification'} code is {code}.\n"
        f"It is valid for {s.OTP_TTL_MINUTES} minutes. If you did not try to create an account, ignore this email.\n"
    )
    # The logo: LOGO_URL when one is set, otherwise the bundled logo attached INSIDE the email (shows without any hosting).
    embed = not s.LOGO_URL and LOGO_FILE.exists()
    logo_src = f"cid:{LOGO_CID}" if embed else s.LOGO_URL
    msg.add_alternative(verification_html(s.APP_NAME, first_name, code, s.OTP_TTL_MINUTES, logo_src, kind), subtype="html")
    if embed:
        msg.get_payload()[-1].add_related(LOGO_FILE.read_bytes(), "image", "png", cid=f"<{LOGO_CID}>", filename="logo.png")
    return msg


def send_verification_code(to: str, first_name: str, code: str, kind: str = "signup") -> None:
    s = get_settings()
    if not s.SMTP_HOST:
        if s.ENVIRONMENT == "production":   # also refused at startup; belt and braces
            raise ServiceUnavailableError("Email is not configured on the server.")
        log.warning("SMTP is not configured (development): verification code for %s is %s", to, code)
        return
    try:
        if s.SMTP_SECURITY == "ssl":
            server: smtplib.SMTP = smtplib.SMTP_SSL(s.SMTP_HOST, s.SMTP_PORT, timeout=15, context=ssl.create_default_context())
        else:
            server = smtplib.SMTP(s.SMTP_HOST, s.SMTP_PORT, timeout=15)
        with server:
            if s.SMTP_SECURITY == "starttls":
                server.starttls(context=ssl.create_default_context())
            if s.SMTP_USERNAME:
                server.login(s.SMTP_USERNAME, s.SMTP_PASSWORD)
            server.send_message(_message(to, first_name, code, kind))
    except (smtplib.SMTPException, OSError):
        log.exception("Could not send the verification email")   # no code in the log
        raise ServiceUnavailableError("We could not send the verification email. Please try again shortly.") from None
