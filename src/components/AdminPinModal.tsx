import { useEffect, useState } from "react";
import { Shield, ShieldCheck } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Button, inputClassName } from "./ui/Primitives";
import { useToast } from "./ui/Toast";

export const ADMIN_PIN = "12235";

interface AdminPinModalProps {
  isOpen: boolean;
  isAdmin: boolean;
  onClose: () => void;
  onUnlock: () => void;
  onLock: () => void;
}

export function AdminPinModal({
  isOpen,
  isAdmin,
  onClose,
  onUnlock,
  onLock,
}: AdminPinModalProps) {
  const { showToast } = useToast();
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setPin("");
    setError(null);
  }, [isOpen]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (pin.trim() !== ADMIN_PIN) {
      setError("Incorrect Admin PIN.");
      return;
    }
    onUnlock();
    onClose();
    showToast({
      tone: "success",
      title: "Admin Mode enabled",
      description: "Shift restrictions bypassed; click any user to set or overwrite completion time.",
    });
  };

  const handleLock = () => {
    onLock();
    onClose();
    showToast({ tone: "success", title: "Admin Mode locked" });
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={isAdmin ? "Admin Mode Active" : "Admin Access"}
      subtitle={
        isAdmin
          ? "All shift & timer restrictions are bypassed"
          : "Enter Admin PIN to bypass restrictions and overwrite task completions"
      }
      icon={isAdmin ? <ShieldCheck className="h-4 w-4 text-amber-400" /> : <Shield className="h-4 w-4" />}
      maxWidthClass="max-w-sm"
    >
      {isAdmin ? (
        <div className="space-y-4">
          <div className="rounded-xl border border-amber-500/20 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-200">
            While Admin Mode is active, you can complete tasks on past or future
            shifts and click any user on a task to set or overwrite the
            completion hour.
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              Keep Active
            </Button>
            <Button variant="danger" onClick={handleLock}>
              Exit Admin Mode
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              Admin PIN
            </label>
            <input
              type="password"
              inputMode="numeric"
              autoFocus
              value={pin}
              onChange={(e) => {
                setPin(e.target.value);
                setError(null);
              }}
              placeholder="Enter Admin PIN"
              className={inputClassName}
            />
            {error && <p className="mt-1 text-xs text-red-400">{error}</p>}
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={!pin}>
              Unlock Admin
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
