import { Send, Bot, User, Cpu, Loader2, MessageSquarePlus, Square } from 'lucide-react';
import { useState, useRef, useEffect } from 'react';
import { useFilter } from '../../context/FilterContext';
import { useDcuCopilot } from '../../context/DcuCopilotContext';
import { renderChatText } from '../../lib/renderChatText';

// DCU's own AI Assistant page - mirrors AiCopilot.tsx's exact chat UI,
// reading from DcuCopilotContext (its own provider/state/conversation)
// instead of Pharma's CopilotContext.
export default function DcuAiCopilot() {
  const [inputVal, setInputVal] = useState('');
  const { selectedPersona } = useFilter();
  const {
    messages, startNewChat, scrollPositionRef,
    isSending, streamingStarted, sendMessage, stopStreaming,
  } = useDcuCopilot();

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const isFirstRenderRef = useRef(true);
  const wasSendingRef = useRef(false);

  const handleStop = () => stopStreaming();
  const handleNewChat = () => startNewChat();

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    if (isFirstRenderRef.current) {
      container.scrollTop = scrollPositionRef.current;
      isFirstRenderRef.current = false;
      return;
    }
    container.scrollTop = container.scrollHeight;
    scrollPositionRef.current = container.scrollTop;
  }, [messages, isSending, scrollPositionRef]);

  useEffect(() => {
    if (wasSendingRef.current && !isSending) {
      const active = document.activeElement;
      if (active === document.body || active === inputRef.current) {
        inputRef.current?.focus();
      }
    }
    wasSendingRef.current = isSending;
  }, [isSending]);

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    scrollPositionRef.current = e.currentTarget.scrollTop;
  };

  const handleSend = () => {
    const text = inputVal.trim();
    if (!text || isSending) return;
    setInputVal('');
    sendMessage(text, selectedPersona);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') handleSend();
  };

  return (
    <div className="max-w-5xl mx-auto h-[calc(100vh-8rem)] flex flex-col pt-2">
      <div className="mb-4 flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold font-dcuDisplay text-dcu-slate-900 dark:text-dcu-slate-50 flex items-center gap-3">
             <Cpu className="text-dcu-steel-600 dark:text-dcu-steel-400" /> DCU AI Assistant
          </h1>
          <p className="text-sm text-dcu-slate-500 dark:text-dcu-slate-400 mt-1.5">Natural Language to Delayed Coker Unit Insights across all drums — illustrative simulated data</p>
        </div>
        <button
           onClick={handleNewChat}
           className="flex items-center gap-2 px-3 py-2 rounded-md text-sm font-semibold text-dcu-slate-700 dark:text-dcu-slate-200 border border-dcu-slate-300 dark:border-dcu-slate-600 bg-white dark:bg-dcu-slate-900 hover:bg-dcu-slate-50 hover:dark:bg-dcu-slate-800 transition-colors shrink-0"
        >
           <MessageSquarePlus size={16} /> New Chat
        </button>
      </div>

      <div className="flex-1 bg-white dark:bg-dcu-slate-900 rounded-lg shadow-sm border border-dcu-slate-200 dark:border-dcu-slate-700 flex flex-col overflow-hidden">
         <div ref={scrollContainerRef} onScroll={handleScroll} className="flex-1 overflow-y-auto p-6 space-y-6">
            {messages.map((chat, idx) => (
               <div key={idx} className={`flex gap-4 ${chat.sender === 'user' ? 'justify-end' : 'justify-start'}`}>
                  {chat.sender === 'ai' && (
                     <div className="w-8 h-8 rounded-full bg-dcu-steel-100 dark:bg-dcu-steel-900/40 flex items-center justify-center text-dcu-steel-700 dark:text-dcu-steel-400 shrink-0">
                        <Bot size={18} />
                     </div>
                  )}
                  <div className={`px-5 py-3.5 rounded-dcu-card max-w-[85%] sm:max-w-[75%] whitespace-pre-wrap text-sm leading-relaxed ${
                     chat.sender === 'user' ? 'bg-dcu-steel-600 text-white rounded-br-sm shadow-sm' : 'bg-dcu-slate-50 dark:bg-dcu-slate-800 text-dcu-slate-800 dark:text-dcu-slate-100 border border-dcu-slate-100 dark:border-dcu-slate-800 rounded-bl-sm shadow-sm'
                  }`}>
                     {chat.sender === 'ai' ? renderChatText(chat.text) : chat.text}
                  </div>
                  {chat.sender === 'user' && (
                     <div className="w-8 h-8 rounded-full bg-dcu-slate-200 dark:bg-dcu-slate-700 flex items-center justify-center text-dcu-slate-600 dark:text-dcu-slate-400 shrink-0">
                        <User size={18} />
                     </div>
                  )}
               </div>
            ))}
            {isSending && !streamingStarted && (
               <div className="flex gap-4 justify-start">
                  <div className="w-8 h-8 rounded-full bg-dcu-steel-100 dark:bg-dcu-steel-900/40 flex items-center justify-center text-dcu-steel-700 dark:text-dcu-steel-400 shrink-0">
                     <Bot size={18} />
                  </div>
                  <div className="px-5 py-3.5 rounded-dcu-card rounded-bl-sm bg-dcu-slate-50 dark:bg-dcu-slate-800 border border-dcu-slate-100 dark:border-dcu-slate-800 shadow-sm text-dcu-slate-400 dark:text-dcu-slate-500">
                     <Loader2 size={16} className="animate-spin" />
                  </div>
               </div>
            )}
         </div>
         <div className="p-4 bg-dcu-slate-50 dark:bg-dcu-slate-800 border-t border-dcu-slate-200 dark:border-dcu-slate-700">
            <div className="flex items-center gap-3 bg-white dark:bg-dcu-slate-900 p-2 rounded-lg border border-dcu-slate-300 dark:border-dcu-slate-600 shadow-sm focus-within:ring-2 focus-within:ring-dcu-steel-500 focus-within:border-dcu-steel-500">
               <input
                  ref={inputRef}
                  type="text"
                  className="flex-1 bg-transparent px-3 py-1.5 outline-none text-dcu-slate-800 dark:text-dcu-slate-100 text-sm placeholder-dcu-slate-400 dark:placeholder-dcu-slate-500"
                  placeholder="Ask a DCU question... (e.g. Any drums in critical state right now?)"
                  value={inputVal}
                  onChange={(e) => setInputVal(e.target.value)}
                  onKeyDown={handleKeyDown}
                  disabled={isSending}
               />
               {isSending ? (
                  <button
                     className="p-2 bg-dcu-slate-900 hover:bg-dcu-slate-950 text-white rounded-md transition-colors"
                     onClick={handleStop}
                     title="Stop generating"
                     aria-label="Stop generating"
                  >
                     <Square size={18} />
                  </button>
               ) : (
                  <button
                     className="p-2 bg-dcu-slate-900 hover:bg-dcu-slate-950 disabled:bg-dcu-slate-300 text-white rounded-md transition-colors"
                     onClick={handleSend}
                     disabled={!inputVal.trim()}
                     aria-label="Send message"
                  >
                     <Send size={18} />
                  </button>
               )}
            </div>
         </div>
      </div>
    </div>
  );
}
