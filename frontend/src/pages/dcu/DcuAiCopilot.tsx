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
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-3">
             <Cpu className="text-orange-600" /> DCU AI Assistant
          </h1>
          <p className="text-sm text-gray-500 mt-1.5">Natural Language to Delayed Coker Unit Insights across all drums — illustrative simulated data</p>
        </div>
        <button
           onClick={handleNewChat}
           className="flex items-center gap-2 px-3 py-2 rounded-md text-sm font-semibold text-gray-700 border border-gray-300 bg-white hover:bg-gray-50 transition-colors shrink-0"
        >
           <MessageSquarePlus size={16} /> New Chat
        </button>
      </div>

      <div className="flex-1 bg-white rounded-lg shadow-sm border border-gray-200 flex flex-col overflow-hidden">
         <div ref={scrollContainerRef} onScroll={handleScroll} className="flex-1 overflow-y-auto p-6 space-y-6">
            {messages.map((chat, idx) => (
               <div key={idx} className={`flex gap-4 ${chat.sender === 'user' ? 'justify-end' : 'justify-start'}`}>
                  {chat.sender === 'ai' && (
                     <div className="w-8 h-8 rounded-full bg-orange-100 flex items-center justify-center text-orange-700 shrink-0">
                        <Bot size={18} />
                     </div>
                  )}
                  <div className={`px-5 py-3.5 rounded-2xl max-w-[85%] sm:max-w-[75%] whitespace-pre-wrap text-sm leading-relaxed ${
                     chat.sender === 'user' ? 'bg-orange-600 text-white rounded-br-sm shadow-sm' : 'bg-gray-50 text-gray-800 border border-gray-100 rounded-bl-sm shadow-sm'
                  }`}>
                     {chat.sender === 'ai' ? renderChatText(chat.text) : chat.text}
                  </div>
                  {chat.sender === 'user' && (
                     <div className="w-8 h-8 rounded-full bg-gray-200 flex items-center justify-center text-gray-600 shrink-0">
                        <User size={18} />
                     </div>
                  )}
               </div>
            ))}
            {isSending && !streamingStarted && (
               <div className="flex gap-4 justify-start">
                  <div className="w-8 h-8 rounded-full bg-orange-100 flex items-center justify-center text-orange-700 shrink-0">
                     <Bot size={18} />
                  </div>
                  <div className="px-5 py-3.5 rounded-2xl rounded-bl-sm bg-gray-50 border border-gray-100 shadow-sm text-gray-400">
                     <Loader2 size={16} className="animate-spin" />
                  </div>
               </div>
            )}
         </div>
         <div className="p-4 bg-gray-50 border-t border-gray-200">
            <div className="flex items-center gap-3 bg-white p-2 rounded-lg border border-gray-300 shadow-sm focus-within:ring-2 focus-within:ring-orange-500 focus-within:border-orange-500">
               <input
                  ref={inputRef}
                  type="text"
                  className="flex-1 bg-transparent px-3 py-1.5 outline-none text-gray-800 text-sm placeholder-gray-400"
                  placeholder="Ask a DCU question... (e.g. Any drums in critical state right now?)"
                  value={inputVal}
                  onChange={(e) => setInputVal(e.target.value)}
                  onKeyDown={handleKeyDown}
                  disabled={isSending}
               />
               {isSending ? (
                  <button
                     className="p-2 bg-gray-700 hover:bg-gray-800 text-white rounded-md transition-colors"
                     onClick={handleStop}
                     title="Stop generating"
                     aria-label="Stop generating"
                  >
                     <Square size={18} />
                  </button>
               ) : (
                  <button
                     className="p-2 bg-orange-600 hover:bg-orange-700 disabled:bg-orange-300 text-white rounded-md transition-colors"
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
