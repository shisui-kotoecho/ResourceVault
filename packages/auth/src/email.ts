import type { ServerEnv } from "@rv/config";
import nodemailer, { type Transporter } from "nodemailer";

export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
}

/**
 * Zero-cost email abstraction:
 * - ConsoleEmailProvider works with zero external email services in local dev & air-gapped self-hosting.
 * - SmtpEmailProvider connects to any standard user-configured SMTP server via nodemailer.
 */
export interface EmailProvider {
  readonly name: "console" | "smtp";
  send(message: EmailMessage): Promise<void>;
}

export interface ConsoleEmailOptions {
  readonly silent?: boolean;
  readonly onSend?: (message: EmailMessage) => void;
}

export class ConsoleEmailProvider implements EmailProvider {
  readonly name = "console" as const;
  readonly sentMessages: EmailMessage[] = [];
  private readonly silent: boolean;
  private readonly onSend?: (message: EmailMessage) => void;

  constructor(options: ConsoleEmailOptions = {}) {
    this.silent = options.silent ?? false;
    this.onSend = options.onSend;
  }

  async send(message: EmailMessage): Promise<void> {
    this.sentMessages.push(message);
    this.onSend?.(message);
    if (!this.silent) {
      console.info(
        `[ResourceVault Email/Console] To: ${message.to} | Subject: ${message.subject}\n${message.text}`,
      );
    }
  }
}

export interface SmtpConfig {
  readonly host: string;
  readonly port: number;
  readonly secure: boolean;
  readonly user?: string;
  readonly pass?: string;
  readonly from: string;
}

export class SmtpEmailProvider implements EmailProvider {
  readonly name = "smtp" as const;
  private readonly transporter: Transporter;
  private readonly from: string;

  constructor(config: SmtpConfig) {
    this.from = config.from;
    this.transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      ...(config.user ? { auth: { user: config.user, pass: config.pass ?? "" } } : {}),
    });
  }

  async send(message: EmailMessage): Promise<void> {
    await this.transporter.sendMail({
      from: this.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
  }
}

export function createEmailProvider(
  env: Pick<
    ServerEnv,
    | "EMAIL_PROVIDER"
    | "SMTP_HOST"
    | "SMTP_PORT"
    | "SMTP_SECURE"
    | "SMTP_USER"
    | "SMTP_PASS"
    | "SMTP_FROM"
  >,
  consoleOptions?: ConsoleEmailOptions,
): EmailProvider {
  if (env.EMAIL_PROVIDER === "smtp") {
    if (!env.SMTP_HOST) {
      throw new Error("SMTP_HOST must be configured when EMAIL_PROVIDER=smtp");
    }
    return new SmtpEmailProvider({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE,
      user: env.SMTP_USER,
      pass: env.SMTP_PASS,
      from: env.SMTP_FROM,
    });
  }

  return new ConsoleEmailProvider(consoleOptions);
}
