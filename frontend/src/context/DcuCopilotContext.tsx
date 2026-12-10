import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { streamDcuCopilotMessage } from '../lib/dcuApi';
import { ApiError, StreamAbortedError } from '../lib/api';

// DCU's own copy of CopilotContext - same "lift state above the router"
// pattern (so switching DCU tabs doesn't lose the chat, and a refresh is
// survived via sessionStorage), but its own independent storage keys/state.
// Never shares a conversation, a message history, or any state with
// Pharma's CopilotProvider.

export interface DcuChatMessage {
  sender: 'user' | 'ai';
  text: string;
}

export const DCU_WELCOME_MESSAGE: DcuChatMessage = {
  sender: 'ai',
  text: 'Ask me about DCU drums — status, KPI predictions, process parameter forecasts, the fault classifier\'s current read, alerts, recommendations, or comparisons with the Golden Cycle. You can ask about one drum, one unit, or all drums.',
};

const MESSAGES_STORAGE_KEY = 'dcuCopilot.messages';
const CONVERSATION_ID_STORAGE_KEY = 'dcuCopilot.conversationId';

function loadStoredMessages(): DcuChatMessage[] {
  try {
    const raw = sessionStorage.getItem(MESSAGES_STORAGE_KEY);
    if (!raw) return [DCU_WELCOME_MESSAGE];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : [DCU_WELCOME_MESSAGE];
  } catch {
    return [DCU_WELCOME_MESSAGE];
  }
}

function loadStoredConversationId(): string | null {
  try {
    return sessionStorage.getItem(CONVERSATION_ID_STORAGE_KEY);
  } catch {
    return null;
  }
}

interface DcuCopilotContextType {
  messages: DcuChatMessage[];
  setMessages: React.Dispatch<React.SetStateAction<DcuChatMessage[]>>;
  conversationId: string | null;
  setConversationId: (val: string | null) => void;
  startNewChat: () => void;
  isSending: boolean;
  streamingStarted: boolean;
  sendMessage: (text: string, persona: string) => void;
  stopStreaming: () => void;
  scrollPositionRef: React.MutableRefObject<number>;
}

const DcuCopilotContext = createContext<DcuCopilotContextType | undefined>(undefined);

export function DcuCopilotProvider({ children }: { children: React.ReactNode }) {
  const [messages, setMessages] = useState<DcuChatMessage[]>(loadStoredMessages);
  const [conversationId, setConversationId] = useState<string | null>(loadStoredConversationId);
  const [isSending, setIsSending] = useState(false);
  const [streamingStarted, setStreamingStarted] = useState(false);
  const scrollPositionRef = useRef(0);

  const messagesRef = useRef(messages);
  const conversationIdRef = useRef(conversationId);
  useEffect(() => { messagesRef.current = messages; }, [messages]);
  useEffect(() => { conversationIdRef.current = conversationId; }, [conversationId]);

  const abortRef = useRef<AbortController | null>(null);
  const isSendingRef = useRef(false);

  const stopStreaming = () => abortRef.current?.abort();

  const sendMessage = (text: string, persona: string) => {
    if (isSendingRef.current) return;

    const historyForRequest = messagesRef.current.map(m => ({
      role: m.sender === 'user' ? ('user' as const) : ('assistant' as const),
      content: m.text,
    }));

    setMessages(prev => [...prev, { sender: 'user', text }]);
    isSendingRef.current = true;
    setIsSending(true);
    setStreamingStarted(false);
    const controller = new AbortController();
    abortRef.current = controller;
    let hasStartedMessage = false;

    streamDcuCopilotMessage(text, conversationIdRef.current, persona, historyForRequest, {
      onConversationId: setConversationId,
      onChunk: (piece) => {
        if (!hasStartedMessage) {
          hasStartedMessage = true;
          setStreamingStarted(true);
          setMessages(prev => [...prev, { sender: 'ai', text: piece }]);
        } else {
          setMessages(prev => {
            const next = [...prev];
            const last = next[next.length - 1];
            next[next.length - 1] = { ...last, text: last.text + piece };
            return next;
          });
        }
      },
    }, controller.signal)
      .then(() => {
        if (!hasStartedMessage) {
          setMessages(prev => [...prev, { sender: 'ai', text: 'The AI Assistant is temporarily unavailable. Please try again shortly.' }]);
        }
      })
      .catch((err) => {
        if (err instanceof StreamAbortedError) {
          if (err.reason === 'timeout') {
            setMessages(prev => [...prev, { sender: 'ai', text: err.message }]);
          } else if (!hasStartedMessage) {
            setMessages(prev => [...prev, { sender: 'ai', text: 'Stopped.' }]);
          }
        } else {
          const detail = err instanceof ApiError ? err.message : 'Something went wrong reaching the DCU AI Assistant.';
          setMessages(prev => [...prev, { sender: 'ai', text: detail }]);
        }
      })
      .finally(() => {
        abortRef.current = null;
        isSendingRef.current = false;
        setIsSending(false);
      });
  };

  useEffect(() => {
    try {
      sessionStorage.setItem(MESSAGES_STORAGE_KEY, JSON.stringify(messages));
    } catch {
      // sessionStorage unavailable - chat still works for this page lifetime.
    }
  }, [messages]);

  useEffect(() => {
    try {
      if (conversationId) {
        sessionStorage.setItem(CONVERSATION_ID_STORAGE_KEY, conversationId);
      } else {
        sessionStorage.removeItem(CONVERSATION_ID_STORAGE_KEY);
      }
    } catch {
      // See above.
    }
  }, [conversationId]);

  const startNewChat = () => {
    stopStreaming();
    setMessages([DCU_WELCOME_MESSAGE]);
    setConversationId(null);
    scrollPositionRef.current = 0;
  };

  return (
    <DcuCopilotContext.Provider
      value={{
        messages, setMessages, conversationId, setConversationId, startNewChat,
        isSending, streamingStarted, sendMessage, stopStreaming, scrollPositionRef,
      }}
    >
      {children}
    </DcuCopilotContext.Provider>
  );
}

export function useDcuCopilot() {
  const context = useContext(DcuCopilotContext);
  if (!context) {
    throw new Error('useDcuCopilot must be used within a DcuCopilotProvider');
  }
  return context;
}
