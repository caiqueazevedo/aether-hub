import { Accessibility, X } from 'lucide-react';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

const STORAGE_KEY = 'ah-a11y';
const sizes = [100, 115, 130, 150] as const;
const options = [
  ['contrast', 'Alto contraste'],
  ['readable', 'Fonte de leitura e espaçamento maior'],
  ['links', 'Sublinhar links'],
  ['cursor', 'Cursor maior'],
  ['guide', 'Guia de leitura'],
  ['motion', 'Reduzir movimento'],
] as const;
type Choice = (typeof options)[number][0];
type Preferences = { text?: (typeof sizes)[number] } & Partial<Record<Choice, boolean>>;

function readPreferences(): Preferences {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    const clean: Preferences = {};
    if (sizes.includes(raw?.text)) clean.text = raw.text;
    for (const [key] of options) if (raw?.[key] === true) clean[key] = true;
    return clean;
  } catch {
    return {};
  }
}

function ReadingGuide() {
  const guide = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const place = (y: number) => guide.current?.style.setProperty('--reading-y', y + 'px');
    const pointer = (event: PointerEvent) => place(event.clientY);
    const focus = (event: FocusEvent) => {
      if (!(event.target instanceof Element)) return;
      const rect = event.target.getBoundingClientRect();
      place(rect.top + rect.height / 2);
    };
    document.addEventListener('pointermove', pointer, { passive: true });
    document.addEventListener('focusin', focus);
    return () => {
      document.removeEventListener('pointermove', pointer);
      document.removeEventListener('focusin', focus);
    };
  }, []);
  return <div ref={guide} className="ah-reading-guide" aria-hidden="true" />;
}

const OpenPreferences = createContext<(() => void) | null>(null);

export function AccessibilityButton({ labelled, className = '' }: { labelled?: boolean; className?: string }) {
  const open = useContext(OpenPreferences);
  if (!open) return null;
  return (
    <button
      type="button"
      aria-label="Acessibilidade"
      aria-haspopup="dialog"
      title="Acessibilidade"
      onClick={open}
      className={'ah-a11y-open ' + className}
    >
      <Accessibility size={18} aria-hidden />
      {labelled && <span>Acessibilidade</span>}
    </button>
  );
}

export function AccessibilityProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState(readPreferences);
  const [temporary, setTemporary] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (prefs.text && prefs.text !== 100) root.dataset.ahText = String(prefs.text);
    root.dataset.ahA11y = options.filter(([key]) => prefs[key]).map(([key]) => key).join(' ');
    return () => {
      delete root.dataset.ahText;
      delete root.dataset.ahA11y;
    };
  }, [prefs]);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY || event.key === null) setPrefs(readPreferences());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  function update(next: Preferences) {
    setPrefs(next);
    try {
      if (Object.keys(next).length) localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      else localStorage.removeItem(STORAGE_KEY);
      setTemporary(false);
    } catch {
      setTemporary(true);
    }
  }

  return (
    <OpenPreferences.Provider value={() => dialog.current?.showModal()}>
      {children}
      {prefs.guide && <ReadingGuide />}
      <dialog ref={dialog} className="ah-a11y" aria-labelledby="ah-a11y-title">
        <header>
          <h2 id="ah-a11y-title">Acessibilidade</h2>
          <button type="button" className="ah-a11y-open" aria-label="Fechar acessibilidade" onClick={() => dialog.current?.close()}>
            <X size={18} aria-hidden />
          </button>
        </header>
        <p className="ah-a11y-hint" role="status">
          {temporary ? 'Sem acesso ao armazenamento. As mudanças valem só nesta aba.' : 'As mudanças valem para todas as telas neste navegador.'}
        </p>
        <fieldset>
          <legend>Tamanho do texto</legend>
          <div className="ah-a11y-sizes">
            {sizes.map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="ah-text"
                  value={value}
                  checked={(prefs.text ?? 100) === value}
                  onChange={() => update({ ...prefs, text: value })}
                />
                {value}%
              </label>
            ))}
          </div>
        </fieldset>
        {options.map(([key, label]) => (
          <label key={key} className="ah-a11y-choice">
            <span>{label}</span>
            <input
              type="checkbox"
              aria-describedby={key === 'motion' ? 'ah-motion-hint' : undefined}
              checked={!!prefs[key]}
              onChange={(event) => update({ ...prefs, [key]: event.target.checked })}
            />
          </label>
        ))}
        <p id="ah-motion-hint" className="ah-a11y-hint">Sem essa opção, seguimos a preferência de movimento do seu sistema.</p>
        <footer>
          <button type="button" className="ah-btn ah-btn--secondary" onClick={() => update({})}>Restaurar padrão</button>
          <button type="button" className="ah-btn ah-btn--accent" onClick={() => dialog.current?.close()}>Concluir</button>
        </footer>
      </dialog>
    </OpenPreferences.Provider>
  );
}

