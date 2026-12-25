import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { TriangleAlert, UserPlus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";

import { ModulePicker } from "@/components/app/module-access";
import { PasswordInput } from "@/components/app/password-input";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { createTeamUser } from "@/lib/admin-users.functions";
import { formatFormError, validateNewUser, type NewUserFieldErrors } from "@/lib/form-errors";
import { GRANTABLE_MODULE_IDS, ROLES, type AppRole, type ModuleId } from "@/lib/permissions";
import { useCurrentUser } from "@/lib/api";
import { cn } from "@/lib/utils";

const EMPTY_FORM = {
  fullName: "",
  username: "",
  contactEmail: "",
  password: "",
  role: "manager" as AppRole,
};

function FieldError({ id, message }: { id: string; message?: string | undefined }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-xs font-medium text-destructive">
      {message}
    </p>
  );
}

export function AddUserDialog() {
  const qc = useQueryClient();
  const me = useCurrentUser();
  const isSuperuser = me.data?.isSuperuser === true;
  const availableRoles = isSuperuser ? ROLES : ROLES.filter((r) => r.id !== "superuser");
  const create = useServerFn(createTeamUser);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [modules, setModules] = useState<ModuleId[]>(GRANTABLE_MODULE_IDS);
  const [fieldErrors, setFieldErrors] = useState<NewUserFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);

  const clearFieldError = (key: keyof NewUserFieldErrors) => {
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setFormError(null);
  };

  const reset = () => {
    setForm(EMPTY_FORM);
    setModules(GRANTABLE_MODULE_IDS);
    setFieldErrors({});
    setFormError(null);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const errors = validateNewUser({
      fullName: form.fullName,
      username: form.username,
      contactEmail: form.contactEmail,
      password: form.password,
      modules,
    });
    setFieldErrors(errors);
    const firstError = Object.values(errors).find(Boolean);
    if (firstError) {
      setFormError(firstError);
      toast.error("The new user was not created. Fix the highlighted fields.");
      return;
    }
    setFormError(null);
    setBusy(true);
    try {
      await create({ data: { ...form, modules } });
      toast.success(`Account created for @${form.username.trim().toLowerCase()}`);
      qc.invalidateQueries({ queryKey: ["admin-users"] });
      reset();
      setOpen(false);
    } catch (err) {
      const message = formatFormError(err);
      setFormError(message);
      toast.error("The new user was not created. Check the error message.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm">
          <UserPlus /> Add user
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add user</DialogTitle>
          <DialogDescription>
            They sign in with this username and password — no email or confirmation link needed.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="nu-name">Full name</Label>
            <Input
              id="nu-name"
              required
              minLength={2}
              maxLength={100}
              autoComplete="name"
              aria-invalid={Boolean(fieldErrors.fullName)}
              aria-describedby={fieldErrors.fullName ? "nu-name-error" : undefined}
              className={cn(fieldErrors.fullName && "border-destructive")}
              value={form.fullName}
              onChange={(e) => {
                setForm({ ...form, fullName: e.target.value });
                clearFieldError("fullName");
              }}
            />
            <FieldError id="nu-name-error" message={fieldErrors.fullName} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="nu-username">Username</Label>
              <Input
                id="nu-username"
                required
                minLength={3}
                maxLength={32}
                autoComplete="off"
                placeholder="e.g. ravi.k"
                aria-invalid={Boolean(fieldErrors.username)}
                aria-describedby={fieldErrors.username ? "nu-username-error" : "nu-username-hint"}
                className={cn(fieldErrors.username && "border-destructive")}
                value={form.username}
                onChange={(e) => {
                  setForm({ ...form, username: e.target.value });
                  clearFieldError("username");
                }}
              />
              <FieldError id="nu-username-error" message={fieldErrors.username} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="nu-email">Contact email (optional)</Label>
              <Input
                id="nu-email"
                type="email"
                autoComplete="off"
                placeholder="Not required"
                aria-invalid={Boolean(fieldErrors.contactEmail)}
                aria-describedby={fieldErrors.contactEmail ? "nu-email-error" : undefined}
                className={cn(fieldErrors.contactEmail && "border-destructive")}
                value={form.contactEmail}
                onChange={(e) => {
                  setForm({ ...form, contactEmail: e.target.value });
                  clearFieldError("contactEmail");
                }}
              />
              <FieldError id="nu-email-error" message={fieldErrors.contactEmail} />
            </div>
          </div>
          <p id="nu-username-hint" className="text-xs text-muted-foreground">
            Usernames are unique: 3–32 letters, numbers, dot, dash or underscore. The email is only
            a contact detail — it is never needed to sign in.
          </p>
          <div className="space-y-1.5">
            <Label htmlFor="nu-pw">Temporary password</Label>
            <PasswordInput
              id="nu-pw"
              minLength={8}
              maxLength={72}
              required
              autoComplete="new-password"
              aria-invalid={Boolean(fieldErrors.password)}
              aria-describedby={fieldErrors.password ? "nu-pw-error" : "nu-pw-hint"}
              className={cn(fieldErrors.password && "border-destructive")}
              value={form.password}
              onChange={(e) => {
                setForm({ ...form, password: e.target.value });
                clearFieldError("password");
              }}
            />
            <FieldError id="nu-pw-error" message={fieldErrors.password} />
            <p id="nu-pw-hint" className="text-xs text-muted-foreground">
              At least 8 characters. Share it with the user over a secure channel.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label>Role</Label>
            <Select
              value={form.role}
              onValueChange={(v) => setForm({ ...form, role: v as AppRole })}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {availableRoles.map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.label} — {r.description}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Module access</Label>
            <ModulePicker
              value={modules}
              onChange={(next) => {
                setModules(next);
                clearFieldError("modules");
              }}
            />
            <FieldError id="nu-modules-error" message={fieldErrors.modules} />
            <p className="text-xs text-muted-foreground">
              Admin accounts always see every module. For other roles, only the ticked screens
              appear.
            </p>
          </div>
          {formError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-medium text-destructive"
            >
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
              <span className="whitespace-pre-line">{formError}</span>
            </div>
          )}
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              {busy ? "Creating…" : "Create account"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
