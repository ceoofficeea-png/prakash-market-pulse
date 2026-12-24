import { isValidUsername } from "@/lib/login-identifier";

const FIELD_LABELS: Record<string, string> = {
  fullName: "Full name",
  username: "Username",
  password: "Password",
  contactEmail: "Contact email",
  email: "Email",
  role: "Role",
  modules: "Module access",
};

export type NewUserFieldErrors = Partial<
  Record<"fullName" | "username" | "contactEmail" | "password" | "modules", string>
>;

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Validate the add-user / add-teammate sign-in fields with clear messages. */
export function validateNewUser(input: {
  fullName: string;
  username: string;
  contactEmail?: string | undefined;
  password: string;
  modules: string[];
}): NewUserFieldErrors {
  const errors: NewUserFieldErrors = {};
  const username = input.username.trim();

  if (input.fullName.trim().length < 2) {
    errors.fullName = "Enter the full name (at least 2 characters).";
  }
  if (!username) {
    errors.username = "Enter a username.";
  } else if (username.includes("@")) {
    errors.username =
      "Username is not an email address. Use 3–32 letters, numbers, dot, dash or underscore.";
  } else if (!isValidUsername(username)) {
    errors.username =
      "Username must be 3–32 letters, numbers, dot, dash or underscore, and start with a letter or number.";
  }

  const contactEmail = (input.contactEmail ?? "").trim();
  if (contactEmail && !EMAIL_PATTERN.test(contactEmail)) {
    errors.contactEmail = "Enter a valid email address, for example name@company.com.";
  }

  if (!input.password) {
    errors.password = "Enter a temporary password.";
  } else if (input.password.length < 8) {
    errors.password = "Password is not valid: it must have at least 8 characters.";
  } else if (input.password.length > 72) {
    errors.password = "Password is not valid: it must have 72 characters or fewer.";
  }

  if (input.modules.length === 0) {
    errors.modules = "Choose at least one module.";
  }
  return errors;
}

function friendlyIssue(path: string[], rawMessage: string): string {
  const field = path[0] ?? "";
  const label = FIELD_LABELS[field] ?? field;
  const msg = rawMessage.trim();
  let text = msg;
  const lower = msg.toLowerCase();
  if (field === "username") {
    if (/regex|invalid_string|use letters|use 3/.test(lower)) {
      text =
        "Username must be 3–32 letters, numbers, dot, dash or underscore, and start with a letter or number.";
    } else if (/too small|too big|min|max/.test(lower) && !/3–32|3-32|letters/.test(lower)) {
      text = "Username must be 3–32 characters long.";
    }
  } else if (field === "password") {
    if (/too small|at least|min|>=|8/.test(lower) && !/fewer|72/.test(lower)) {
      text = "Password is not valid: it must have at least 8 characters.";
    } else if (/too big|max|72/.test(lower)) {
      text = "Password is not valid: it must have 72 characters or fewer.";
    }
  } else if (field === "contactEmail" || field === "email") {
    text = "Enter a valid email address, for example name@company.com.";
  } else if (field === "modules") {
    text = "Choose at least one module.";
  } else if (field === "fullName") {
    text = "Enter the full name (at least 2 characters).";
  }
  return label && !text.toLowerCase().startsWith(label.toLowerCase())
    ? `${label}: ${text}`
    : text;
}

/**
 * Turns a server function error into a short message. Server validation errors
 * can arrive as a JSON array of Zod issues; each issue is shown on its own line
 * with a readable field name.
 */
export function formatFormError(error: unknown): string {
  const fallback = "Could not save. Check the form and try again.";
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  const trimmed = raw.trim();
  if (!trimmed) return fallback;

  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { issues?: unknown }).issues)
          ? ((parsed as { issues: unknown[] }).issues)
          : [parsed];
      const lines = list
        .map((issue) => {
          if (!issue || typeof issue !== "object") return "";
          const rec = issue as { path?: unknown; message?: unknown };
          const path = Array.isArray(rec.path) ? rec.path.map(String) : [];
          const message = typeof rec.message === "string" ? rec.message : "";
          if (!message) return "";
          return friendlyIssue(path, message);
        })
        .filter(Boolean);
      if (lines.length > 0) return Array.from(new Set(lines)).join("\n");
    } catch {
      // Not JSON; fall through to the plain message.
    }
  }

  if (/invalid login credentials/i.test(trimmed)) return "The username or password is not correct.";
  return trimmed;
}
