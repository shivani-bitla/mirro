// Bonus: voice to sticky notes using the browser's Web Speech API.
import { useEffect, useRef, useState } from 'react';
import { STICKY_COLORS } from '../board/controller.js';

export function useVoiceStickies(store, ctlRef) {
  const Rec = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const recRef = useRef(null);
  const countRef = useRef(0);

  useEffect(() => () => recRef.current?.stop(), []);

  const addSticky = (text) => {
    const ctl = ctlRef.current;
    if (!store || !ctl || !text.trim()) return;
    const c = ctl.viewCenter();
    const i = countRef.current++;
    const id = store.create({
      type: 'sticky', text: text.trim().replace(/^./, (m) => m.toUpperCase()),
      x: Math.round(c.x - 330 + (i % 3) * 220), y: Math.round(c.y - 200 + Math.floor(i / 3) % 4 * 220),
      fill: STICKY_COLORS[(i + 4) % STICKY_COLORS.length],
    });
    ctl.select([id]);
  };

  const toggle = () => {
    if (!Rec) return;
    if (listening) { recRef.current?.stop(); return; }
    const rec = new Rec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = navigator.language || 'en-US';
    rec.onresult = (ev) => {
      let live = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) {
          // split long dictation into one sticky per sentence
          r[0].transcript.split(/(?<=[.!?])\s+|\s+(?:next|new note)\s+/i).forEach(addSticky);
        } else live += r[0].transcript;
      }
      setInterim(live);
    };
    rec.onend = () => { setListening(false); setInterim(''); };
    rec.onerror = () => setListening(false);
    rec.start();
    recRef.current = rec;
    countRef.current = 0;
    setListening(true);
  };

  return { supported: Boolean(Rec), listening, interim, toggle };
}
