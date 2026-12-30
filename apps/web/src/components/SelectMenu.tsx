import { Check, ChevronDown, Search, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';

export interface SelectMenuOption {
  value: string;
  label: string;
  group?: string;
  subtitle?: string;
  badge?: string;
  indent?: boolean;
  accent?: boolean;
  disabled?: boolean;
}

export interface SelectMenuProps {
  id?: string;
  ariaLabel: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly SelectMenuOption[];
  placeholder?: string;
  title?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyText?: string;
  disabled?: boolean;
  compact?: boolean;
}

const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

/**
 * Menu de seleção estilizado e acessível (popover no desktop, bottom sheet no celular),
 * com suporte a grupos, subcategorias recuadas, selos, subtítulos e busca rápida.
 */
export function SelectMenu({
  id,
  ariaLabel,
  value,
  onChange,
  options,
  placeholder = 'Selecionar…',
  title,
  searchable,
  searchPlaceholder = 'Buscar…',
  emptyText = 'Nenhuma opção encontrada.',
  disabled = false,
  compact = false,
}: SelectMenuProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [openUp, setOpenUp] = useState(false);
  const [desktopPos, setDesktopPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
  } | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const selected = useMemo(() => options.find((o) => o.value === value), [options, value]);
  const showSearch = searchable ?? options.length >= 8;

  const filtered = useMemo(() => {
    const q = normalize(query);
    if (!q) return options;
    return options.filter((o) => {
      if (o.accent) return true;
      return (
        normalize(o.label).includes(q) ||
        (o.subtitle ? normalize(o.subtitle).includes(q) : false) ||
        (o.group ? normalize(o.group).includes(q) : false) ||
        (o.badge ? normalize(o.badge).includes(q) : false)
      );
    });
  }, [options, query]);

  const sections = useMemo(() => {
    const out: { group: string | null; items: { opt: SelectMenuOption; flatIndex: number }[] }[] =
      [];
    const byGroup = new Map<string | null, { opt: SelectMenuOption; flatIndex: number }[]>();
    filtered.forEach((opt, flatIndex) => {
      const key = opt.group ?? null;
      let bucket = byGroup.get(key);
      if (!bucket) {
        bucket = [];
        byGroup.set(key, bucket);
        out.push({ group: key, items: bucket });
      }
      bucket.push({ opt, flatIndex });
    });
    return out;
  }, [filtered]);

  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
    setActiveIndex(-1);
  }, []);

  const updatePosition = useCallback(() => {
    if (!triggerRef.current || typeof window === 'undefined') return;
    const isDesktop =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(min-width: 640px)').matches
        : window.innerWidth >= 640;
    if (!isDesktop) {
      setDesktopPos(null);
      setOpenUp(false);
      return;
    }
    const rect = triggerRef.current.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom;
    const above = rect.top;
    const shouldOpenUp = below < 280 && above > below;
    const width = Math.max(220, Math.min(rect.width, window.innerWidth - 16));
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    setOpenUp(shouldOpenUp);
    setDesktopPos(
      shouldOpenUp
        ? { bottom: window.innerHeight - rect.top + 6, left, width }
        : { top: rect.bottom + 6, left, width },
    );
  }, []);

  const toggle = () => {
    if (disabled) return;
    if (open) {
      close();
      return;
    }
    updatePosition();
    const selIdx = options.findIndex((o) => o.value === value && !o.disabled);
    setActiveIndex(selIdx);
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const isMobile =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-width: 639px)').matches;
    if (showSearch && !isMobile) {
      window.setTimeout(() => searchRef.current?.focus(), 0);
    }
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (
        (!wrapRef.current || !wrapRef.current.contains(target)) &&
        (!panelRef.current || !panelRef.current.contains(target))
      ) {
        close();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
        triggerRef.current?.focus();
      }
    };
    const onScrollOrResize = (e: Event) => {
      if (e.type === 'scroll' && panelRef.current?.contains(e.target as Node)) return;
      updatePosition();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open, showSearch, close, updatePosition]);

  useEffect(() => {
    if (!open || activeIndex < 0 || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLButtonElement>(
      `[data-option-index="${activeIndex}"]`,
    );
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [open, activeIndex]);

  const moveActive = (delta: 1 | -1) => {
    if (filtered.length === 0) return;
    let next = activeIndex;
    for (let step = 0; step < filtered.length; step++) {
      next = (next + delta + filtered.length) % filtered.length;
      if (!filtered[next]?.disabled) {
        setActiveIndex(next);
        return;
      }
    }
  };

  const handleKeyDown = (e: ReactKeyboardEvent) => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle();
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveActive(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveActive(-1);
    } else if (e.key === 'Enter') {
      const opt = activeIndex >= 0 ? filtered[activeIndex] : undefined;
      if (opt && !opt.disabled) {
        e.preventDefault();
        onChange(opt.value);
        setOpen(false);
        setQuery('');
        setActiveIndex(-1);
        triggerRef.current?.focus();
      }
    }
  };

  const sheetTitle = title ?? ariaLabel;
  const selectableCount = filtered.filter((o) => !o.accent).length;

  return (
    <div ref={wrapRef} className={`select-menu${open ? ' select-menu--open' : ''}`}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className={`select-menu__trigger${compact ? ' select-menu__trigger--compact' : ''}`}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={toggle}
        onKeyDown={handleKeyDown}
      >
        <span className="select-menu__value">
          <span
            className={`select-menu__label${selected ? '' : ' select-menu__label--placeholder'}`}
          >
            {selected ? selected.label : placeholder}
          </span>
          {selected?.badge && <span className="select-menu__badge">{selected.badge}</span>}
        </span>
        <ChevronDown
          size={16}
          aria-hidden="true"
          className={`select-menu__chevron${open ? ' select-menu__chevron--open' : ''}`}
        />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <>
            <div className="select-menu__backdrop" aria-hidden="true" onClick={close} />
            <div
              ref={panelRef}
              className={`select-menu__panel${openUp ? ' select-menu__panel--up' : ''}`}
              style={desktopPos ?? undefined}
              role="dialog"
              aria-label={sheetTitle}
              onKeyDown={handleKeyDown}
            >
              <div className="select-menu__sheet-head">
                <strong>{sheetTitle}</strong>
                <button
                  type="button"
                  className="icon-btn select-menu__close"
                  aria-label="Fechar menu"
                  onClick={close}
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </div>

              {showSearch && (
                <div className="select-menu__search">
                  <Search size={15} aria-hidden="true" />
                  <input
                    ref={searchRef}
                    type="text"
                    className="select-menu__search-input"
                    placeholder={searchPlaceholder}
                    aria-label={`Buscar em ${sheetTitle}`}
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setActiveIndex(0);
                    }}
                  />
                  {query && (
                    <button
                      type="button"
                      className="select-menu__search-clear"
                      aria-label="Limpar busca"
                      onClick={() => {
                        setQuery('');
                        searchRef.current?.focus();
                      }}
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}

              <div
                ref={listRef}
                className="select-menu__list"
                role="listbox"
                aria-label={sheetTitle}
              >
                {selectableCount === 0 && !filtered.some((o) => o.accent) ? (
                  <p className="select-menu__empty muted">{emptyText}</p>
                ) : (
                  sections.map((section, sIdx) => (
                    <div key={section.group ?? `g-${sIdx}`} className="select-menu__group">
                      {section.group && (
                        <div className="select-menu__group-label">{section.group}</div>
                      )}
                      {section.items.map(({ opt, flatIndex }) => {
                        const isSelected = opt.value === value && !opt.accent;
                        const isActive = flatIndex === activeIndex;
                        const classes = [
                          'select-menu__option',
                          isSelected ? 'select-menu__option--selected' : '',
                          isActive ? 'select-menu__option--active' : '',
                          opt.indent ? 'select-menu__option--indent' : '',
                          opt.accent ? 'select-menu__option--accent' : '',
                        ]
                          .filter(Boolean)
                          .join(' ');
                        return (
                          <button
                            key={`${opt.value}-${flatIndex}`}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            data-option-index={flatIndex}
                            disabled={opt.disabled}
                            className={classes}
                            onMouseEnter={() => setActiveIndex(flatIndex)}
                            onClick={() => {
                              if (opt.disabled) return;
                              onChange(opt.value);
                              setOpen(false);
                              setQuery('');
                              setActiveIndex(-1);
                              triggerRef.current?.focus();
                            }}
                          >
                            <span className="select-menu__option-body">
                              <span className="select-menu__option-row">
                                <span className="select-menu__option-label">{opt.label}</span>
                                {opt.badge && (
                                  <span
                                    className={`select-menu__badge${
                                      opt.badge === 'Mesmo valor'
                                        ? ' select-menu__badge--match'
                                        : ''
                                    }`}
                                  >
                                    {opt.badge}
                                  </span>
                                )}
                              </span>
                              {opt.subtitle && (
                                <span className="select-menu__option-sub">{opt.subtitle}</span>
                              )}
                            </span>
                            {isSelected && (
                              <Check size={16} aria-hidden="true" className="select-menu__check" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  ))
                )}
              </div>
            </div>
          </>,
          document.body,
        )}
    </div>
  );
}
