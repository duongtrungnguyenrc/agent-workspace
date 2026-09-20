import { useCallback, useEffect, useState } from "react";
import { CheckIcon, CopyIcon, WifiIcon } from "lucide-react";
import { api } from "../lib/api";
import { mutedTextClass } from "../lib/styles";
import type { DiscoverySettings } from "../types/workspace";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "./Badge";
import { QrCode } from "./QrCode";

/**
 * Reaching this workspace from another device on the same wifi.
 *
 * The nearest thing to remote access there is: no provider, no tunnel, nothing dialling out — the phone on the
 * sofa is already on the same wire as the machine. It shows here rather than under co-work because it is about
 * getting into *this* workspace, which is the one thing co-work never does.
 */
export function LanAddressCard({
  onError,
}: {
  onError: (message: string | null) => void;
}) {
  const [settings, setSettings] = useState<DiscoverySettings | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      setSettings(await api.discovery());
    } catch {
      /* The tab above says why, if anything is wrong. */
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (!settings) return null;
  const url = settings.lanEnabled ? settings.lanUrl : null;

  return (
    <Card className="gap-4 p-5">
      <div>
        <h2 className="flex items-center gap-2 font-semibold">
          <WifiIcon className="size-4 text-primary" /> On your own wifi
        </h2>
        <p className={`mt-1 ${mutedTextClass}`}>
          A device on the same network reaches this workspace directly — no
          tunnel, no provider, nothing to install.
        </p>
      </div>

      {url ? (
        <div className="grid gap-4 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-start">
          <div className="mx-auto rounded-xl border bg-white p-2 sm:mx-0">
            <QrCode value={url} size={148} title="This workspace on your wifi" />
          </div>
          <div className="grid content-start gap-2">
            <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
              <Badge tone="emerald">Reachable</Badge>
              {settings.addresses.map((entry) => entry.name).join(", ")}
            </span>
            <div className="flex items-center gap-2">
              <Input
                readOnly
                value={url}
                className="font-mono text-xs"
                onFocus={(event) => event.currentTarget.select()}
              />
              <Button
                size="sm"
                variant={copied ? "outline" : "default"}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(url);
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 2000);
                  } catch {
                    onError(null);
                  }
                }}
              >
                {copied ? <CheckIcon /> : <CopyIcon />}
              </Button>
            </div>
            <p className={mutedTextClass}>
              Point a phone at it and sign in with the password below. To put
              somebody on one ticket instead of the whole board, make an invite
              from that ticket.
            </p>
          </div>
        </div>
      ) : (
        <p className="m-0 rounded-lg border border-dashed px-3 py-3 text-xs text-muted-foreground">
          This workspace answers on this machine only. Turning on{" "}
          <strong>Work with others on this network</strong> under Co-work also
          makes it reachable from your other devices.
        </p>
      )}
    </Card>
  );
}
