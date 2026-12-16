"""Email, used for one thing: invite codes, sent to the owner. SMTP with STARTTLS (Oracle Cloud Email Delivery
or any other provider), turned on by HISAAB_MAIL=smtp; tests use TestMailer, which only keeps what it was given."""
from __future__ import annotations

import smtplib
import ssl
from dataclasses import dataclass, field
from email.message import EmailMessage
from email.utils import formataddr, make_msgid
from typing import Protocol


class Mailer(Protocol):
    def send(self, to: str, subject: str, text: str) -> None: ...


@dataclass
class SmtpMailer:
    host: str
    port: int
    user: str
    password: str
    sender: str  # the approved From address, e.g. invite@fold.jusjos.com

    def send(self, to: str, subject: str, text: str) -> None:
        msg = EmailMessage()
        msg["From"] = formataddr(("Fold", self.sender))
        msg["To"] = to
        msg["Subject"] = subject
        msg["Message-ID"] = make_msgid(domain=self.sender.rpartition("@")[2] or None)
        msg.set_content(text)
        with smtplib.SMTP(self.host, self.port, timeout=20) as smtp:
            smtp.starttls(context=ssl.create_default_context())
            smtp.login(self.user, self.password)
            smtp.send_message(msg)


@dataclass
class TestMailer:
    """Tests and development only: keeps the mail instead of sending it."""
    __test__ = False  # not a pytest test class
    outbox: list[tuple[str, str, str]] = field(default_factory=list)
    fail: bool = False

    def send(self, to: str, subject: str, text: str) -> None:
        if self.fail:
            raise OSError("mail server unreachable")
        self.outbox.append((to, subject, text))
