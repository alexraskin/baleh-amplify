import { useEffect, useState } from "react";

import type { Message } from "@shared/messages.ts";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { FormMessage } from "@/components/ui/form-message";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useCurrentUser } from "@/features/profile/use-current-user";
import { useI18n } from "@/lib/i18n";

import { jumpTo } from "./jump-to";
import { useMessageSearch } from "./queries";

export interface MessageSearchProps {
  roomId: string;
  open: boolean;
  onClose: () => void;
}

/** Finds messages in a room by what the viewer reads (their translation) or the original. */
export function MessageSearch({ roomId, open, onClose }: MessageSearchProps) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onClose={onClose} title={t("search.title")}>
      {open && <SearchBody roomId={roomId} onClose={onClose} />}
    </Dialog>
  );
}

function SearchBody({ roomId, onClose }: { roomId: string; onClose: () => void }) {
  const { t, format } = useI18n();
  const user = useCurrentUser();
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");

  // Each keystroke would decrypt up to a thousand messages on the server.
  useEffect(() => {
    const timer = setTimeout(() => setQ(input.trim()), 300);
    return () => clearTimeout(timer);
  }, [input]);

  const search = useMessageSearch(roomId, q);
  const results = search.data?.pages.flatMap((page) => page.messages) ?? [];

  function textFor(message: Message) {
    const translation = message.translations.find(
      ({ language, status }) => language === user.preferredLanguage && status === "done",
    );
    return translation?.text || message.text;
  }

  function open(message: Message) {
    onClose();
    // After the dialog closes, so the page isn't inert while it scrolls.
    requestAnimationFrame(() => jumpTo(message.id));
  }

  return (
    <div className="flex flex-col gap-4">
      <Input
        label={t("search.label")}
        type="search"
        dir="auto"
        data-autofocus
        value={input}
        onChange={(event) => setInput(event.target.value)}
      />
      {q && search.isPending ? (
        <div className="flex justify-center py-4">
          <Spinner label={t("search.searching")} />
        </div>
      ) : search.isError ? (
        <FormMessage>{t("search.failed")}</FormMessage>
      ) : q && results.length === 0 && !search.hasNextPage ? (
        <p className="text-sm text-text-muted">{t("search.noResults")}</p>
      ) : (
        <ul className="flex max-h-96 flex-col gap-1 overflow-y-auto">
          {results.map((message) => (
            <li key={message.id}>
              <button
                type="button"
                onClick={() => open(message)}
                aria-label={`${message.senderName ?? t("common.formerMember")}: ${textFor(message)}`}
                className="flex min-h-11 w-full flex-col gap-0.5 rounded-xl px-3 py-2 text-start hover:bg-surface-2"
              >
                <span className="flex justify-between gap-2 text-xs text-text-muted">
                  <bdi>{message.senderName ?? t("common.formerMember")}</bdi>
                  <span>{format.dayTime(message.createdAt)}</span>
                </span>
                <span dir="auto" className="line-clamp-2 text-sm text-text">
                  <bdi>{textFor(message)}</bdi>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {q && search.hasNextPage && (
        <Button
          variant="secondary"
          disabled={search.isFetchingNextPage}
          onClick={() => search.fetchNextPage()}
        >
          {t("search.older")}
        </Button>
      )}
    </div>
  );
}
