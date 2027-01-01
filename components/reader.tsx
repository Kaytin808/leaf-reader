'use client';
/* oxlint-disable react/react-compiler -- Effects synchronize imperative document renderers and browser preferences; React compiler is not enabled. */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useCallback,
  type CSSProperties,
} from 'react';
import type { Book, Rendition } from 'epubjs';
import type { Location } from 'epubjs/types/rendition';
import type Contents from 'epubjs/types/contents';
import type { PDFDocumentProxy, PDFDocumentLoadingTask } from 'pdfjs-dist';
import {
  ArrowLeft,
  ArrowRight,
  Bookmark as BookmarkIcon,
  Check,
  Clock,
  Eye,
  EyeOff,
  Highlighter,
  List,
  LockKeyhole,
  Minus,
  Plus,
  StickyNote,
  Settings2,
  X,
  LoaderCircle,
  Trash2,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@/components/ui/select';
import { Progress } from '@/components/ui/progress';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import {
  getFile,
  updateBook,
  errorMessage,
  epubPageLabel,
  isBookFinished,
  type LibraryBook,
  type Highlight,
  type HighlightColor,
  type Position,
} from '@/lib/library';
import { prepareEpub, splitText } from '@/lib/book-files';
import {
  CHAPTER_HISTORY_VERSION,
  chapterReadingStatus,
  chapterIndex,
  positionForEpub,
  repairChapterLabel,
  type Chapter,
} from '@/lib/chapters';
import { ThemePicker, useAppTheme } from '@/components/theme-provider';
import type { AppThemeDefinition } from '@/lib/themes';
import { bindReaderTaps } from '@/lib/reader-gestures';
import { EpubReflow, positionAfterReflow } from '@/lib/epub-reflow';
import {
  clearPageShift,
  clearPageSlide,
  displayAtLine,
  firstVisibleTextCfi,
  PAGE_SHIFT_CSS,
  reportLatestLocation,
  restoreEpubLocation,
  resizeEpubAt,
} from '@/lib/epub-location';
import { ImagePage, PdfPage, ZoomControls } from '@/components/zoom-reader';
import { bindNativeReaderTaps } from '@/lib/native-reader-taps';
import { version } from '@/package.json';
import {
  addReadingActivity,
  estimatedTimeRemainingStatus,
  localDayKey,
  ReadingClock,
  readingTimeStatus,
} from '@/lib/reading-statistics';
import {
  createHighlight,
  HIGHLIGHT_COLOR_NAMES,
  HIGHLIGHT_COLORS,
  highlightColor,
  highlightStyles,
  lastHighlightColor,
  MAX_NOTE_LENGTH,
  rememberHighlightColor,
  withNote,
} from '@/lib/highlights';
import { hapticTap } from '@/lib/haptics';
import {
  beginHighlightVisit,
  finishHighlightVisit,
  moveHighlightVisit,
  type HighlightVisit,
} from '@/lib/highlight-visits';
import {
  DEFAULT_READING_PREFERENCES,
  FONT_STACKS,
  READING_PREFERENCES_VERSION,
  PAGE_TURN_MS,
  pageTurnFrames,
  type ReadingPageTurn,
  LETTER_SPACING,
  LINE_HEIGHTS,
  PAGE_MARGINS,
  normalizeReadingPreferences,
  type ReadingAlignment,
  type ReadingFont,
  type ReadingMargin,
  type ReadingSpacing,
  type ReadingTheme,
} from '@/lib/reading-settings';

type Props = {
  book: LibraryBook;
  onClose: () => void;
  onUpdate: (book: LibraryBook) => void;
};
// Paper and Sepia are fixed; Match theme uses the app theme's page colors.
const FOCUS_TOOLS_MS = 3000;
function pageColors(theme: ReadingTheme, app: AppThemeDefinition) {
  if (theme === 'paper') return { bg: '#ffffff', fg: '#243349' };
  if (theme === 'sepia') return { bg: '#f7eddc', fg: '#443b30' };
  return { bg: app.colors.page, fg: app.colors.pageText };
}
export default function Reader({ book, onClose, onUpdate }: Props) {
  const appTheme = useAppTheme();
  const initial = useRef(book);
  const callback = useRef(onUpdate);
  useEffect(() => {
    callback.current = onUpdate;
  }, [onUpdate]);
  const mount = useRef<HTMLElement>(null);
  const readerRoot = useRef<HTMLDivElement>(null);
  const readerHeader = useRef<HTMLElement>(null);
  const readerFooter = useRef<HTMLDivElement>(null);
  const focusModeButton = useRef<HTMLButtonElement>(null);
  const showControlsButton = useRef<HTMLButtonElement>(null);
  const epub = useRef<Book | null>(null);
  const reflowableEpub = useRef(true);
  const rendition = useRef<Rendition | null>(null);
  const epubReady = useRef(false);
  const pdf = useRef<PDFDocumentProxy | null>(null);
  const current = useRef<Position>(book.position);
  const layoutReflow = useRef(new EpubReflow());
  const [position, setPosition] = useState(book.position);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saveState, setSaveState] = useState('Place saved');
  const [page, setPage] = useState(
    Math.max(1, Number(book.position.location) || 1),
  );
  const pageTurnDelta = useRef(0);
  const [total, setTotal] = useState(0);
  const [textPages, setTextPages] = useState<string[]>([]);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const chapterData = useRef<Chapter[]>([]);
  const [panel, setPanel] = useState<
    'settings' | 'bookmarks' | 'highlights' | 'chapters' | null
  >(null);
  const [highlights, setHighlights] = useState<Highlight[]>(
    book.highlights || [],
  );
  const [pendingHighlight, setPendingHighlight] = useState<Highlight | null>(
    null,
  );
  const [highlightVisit, setHighlightVisit] = useState<HighlightVisit | null>(
    null,
  );
  const highlightVisitRef = useRef<HighlightVisit | null>(null);
  const [highlightTint, setHighlightTint] =
    useState<HighlightColor>(lastHighlightColor);
  const [highlightFilter, setHighlightFilter] = useState<
    HighlightColor | 'all' | 'notes'
  >('all');
  const [recoloring, setRecoloring] = useState<string | null>(null);
  const [editingNote, setEditingNote] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const pendingHighlightRef = useRef<Highlight | null>(null);
  const pendingHighlightRange = useRef<string | null>(null);
  const selectedContents = useRef<Contents | null>(null);
  const epubContents = useRef(new Set<Contents>());
  const [theme, setTheme] = useState<ReadingTheme>(
    DEFAULT_READING_PREFERENCES.theme,
  );
  const [fontSize, setFontSize] = useState(
    DEFAULT_READING_PREFERENCES.fontSize,
  );
  const [font, setFont] = useState<ReadingFont>(
    DEFAULT_READING_PREFERENCES.font,
  );
  const [spacing, setSpacing] = useState<ReadingSpacing>(
    DEFAULT_READING_PREFERENCES.spacing,
  );
  const [margin, setMargin] = useState<ReadingMargin>(
    DEFAULT_READING_PREFERENCES.margin,
  );
  const [alignment, setAlignment] = useState<ReadingAlignment>(
    DEFAULT_READING_PREFERENCES.alignment,
  );
  const [brightness, setBrightness] = useState(
    DEFAULT_READING_PREFERENCES.brightness,
  );
  const [pageTurnsLocked, setPageTurnsLocked] = useState(
    DEFAULT_READING_PREFERENCES.pageTurnsLocked,
  );
  const pageTurnsLockedRef = useRef(pageTurnsLocked);
  pageTurnsLockedRef.current = pageTurnsLocked;
  const [pageTurn, setPageTurn] = useState<ReadingPageTurn>(
    DEFAULT_READING_PREFERENCES.pageTurn,
  );
  const textTurn = useRef<-1 | 1 | null>(null);
  const [haptics, setHaptics] = useState(DEFAULT_READING_PREFERENCES.haptics);
  const [controlsVisible, setControlsVisible] = useState(true);
  const controlsVisibleRef = useRef(true);
  const setReaderControls = useCallback((visible: boolean) => {
    if (controlsVisibleRef.current === visible || navigationPending.current)
      return;
    controlsVisibleRef.current = visible;
    setControlsVisible(visible);
    requestAnimationFrame(() =>
      (visible ? focusModeButton : showControlsButton).current?.focus({
        preventScroll: true,
      }),
    );
  }, []);
  const toggleControls = useCallback(
    () => setReaderControls(!controlsVisibleRef.current),
    [setReaderControls],
  );
  // In Focus, the lock and controls buttons show for a few seconds, then hide
  // until their corner is tapped. That tap only reveals them, so a hidden
  // button is never pressed by accident.
  const [focusTools, setFocusTools] = useState(true);
  const focusToolsTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const focusToolsRevealedAt = useRef(0);
  const showFocusTools = useCallback(() => {
    setFocusTools(true);
    clearTimeout(focusToolsTimer.current);
    focusToolsTimer.current = setTimeout(
      () => setFocusTools(false),
      FOCUS_TOOLS_MS,
    );
  }, []);
  useEffect(() => {
    if (!controlsVisible) showFocusTools();
    return () => clearTimeout(focusToolsTimer.current);
  }, [controlsVisible, showFocusTools]);
  function focusToolPressed() {
    if (Date.now() - focusToolsRevealedAt.current < 400) return false;
    showFocusTools();
    return true;
  }
  useLayoutEffect(() => {
    const root = readerRoot.current;
    const header = readerHeader.current;
    const footer = readerFooter.current;
    if (!root || !header || !footer) return;
    const measure = () => {
      const sizes = [
        ['--reader-header-height', header.scrollHeight],
        ['--reader-footer-height', footer.scrollHeight],
      ] as const;
      for (const [property, height] of sizes) {
        const value = `${Math.ceil(height)}px`;
        if (height > 0 && root.style.getPropertyValue(property) !== value)
          root.style.setProperty(property, value);
      }
    };
    const resize = new ResizeObserver(measure);
    const mutation = new MutationObserver(measure);
    resize.observe(root);
    resize.observe(header);
    resize.observe(footer);
    mutation.observe(header, { subtree: true, childList: true });
    mutation.observe(footer, { subtree: true, childList: true });
    measure();
    return () => {
      resize.disconnect();
      mutation.disconnect();
    };
  }, []);
  const [zoom, setZoom] = useState(1);
  const [zoomReset, setZoomReset] = useState(0);
  function changeZoom(value: number) {
    setZoom(value);
    if (value === 1) setZoomReset((key) => key + 1);
  }
  const [picture, setPicture] = useState<{ src: string; alt: string } | null>(
    null,
  );
  const interaction = useRef({ blocked: true });
  const [pageInput, setPageInput] = useState('');
  const [atStart, setAtStart] = useState(false);
  const [atEnd, setAtEnd] = useState(false);
  const [turning, setTurning] = useState(false);
  const [closing, setClosing] = useState(false);
  const readingClock = useRef(new ReadingClock(book.readingTimeMs ?? 0));
  const persistedReadingTime = useRef(book.readingTimeMs ?? 0);
  const finishedReadingTime = useRef(book.finishedReadingTimeMs);
  const completed = useRef(isBookFinished(book));
  const [isCompleted, setIsCompleted] = useState(isBookFinished(book));
  const [readingTime, setReadingTime] = useState(
    book.finishedReadingTimeMs ?? book.readingTimeMs ?? 0,
  );
  const writeQueue = useRef<Promise<unknown>>(Promise.resolve());
  interaction.current.blocked =
    loading || turning || closing || !!panel || !!picture || !!pendingHighlight;
  const requestedCfi = useRef<string | undefined>(undefined);
  // The first line on screen when the page last moved. Resizes (Focus mode,
  // rotation) keep that exact line visible; any page turn or jump clears it.
  const screenAnchor = useRef<string | undefined>(undefined);
  // The first line on screen when a highlight visit began, so Back to reading
  // spot returns to that exact line (not just the saved page's start).
  const visitReturnLine = useRef<string | undefined>(undefined);
  const navigationPending = useRef(false);
  const colors = pageColors(theme, appTheme.definition);
  const pageBg = colors.bg;
  const pageFg = colors.fg;
  const settings = useRef({
    colors,
    theme,
    fontSize,
    font,
    spacing,
    margin,
    alignment,
  });
  useEffect(() => {
    settings.current = {
      colors,
      theme,
      fontSize,
      font,
      spacing,
      margin,
      alignment,
    };
  });
  const updateHighlightVisit = useCallback((visit: HighlightVisit | null) => {
    highlightVisitRef.current = visit;
    setHighlightVisit(visit);
  }, []);
  const recordHighlightVisitLocation = useCallback(
    (location: Location, target?: string) => {
      const visit = highlightVisitRef.current;
      if (!visit) return false;
      let sectionCount = 0;
      epub.current?.spine.each(() => sectionCount++);
      setAtStart(location.atStart);
      setAtEnd(location.atEnd);
      updateHighlightVisit(
        moveHighlightVisit(
          visit,
          positionForEpub(
            location,
            chapterData.current,
            sectionCount,
            target,
            settings.current.fontSize,
          ),
        ),
      );
      if (!target || requestedCfi.current === target)
        requestedCfi.current = undefined;
      return true;
    },
    [updateHighlightVisit],
  );
  const queueHighlight = useCallback((cfiRange: string, contents: Contents) => {
    if (pendingHighlightRange.current === cfiRange)
      return pendingHighlightRef.current;
    const selectedText = contents.window.getSelection()?.toString() || '';
    const draft = createHighlight(cfiRange, selectedText, current.current);
    if (!draft) return null;
    const repaired = {
      ...draft,
      ...repairChapterLabel(draft, chapterData.current),
    };
    pendingHighlightRange.current = cfiRange;
    pendingHighlightRef.current = repaired;
    selectedContents.current = contents;
    setPendingHighlight(repaired);
    return repaired;
  }, []);
  const save = useCallback(
    (next: Position, reachedEnd = false, pagesRead = 0) => {
      // A highlight visit is a temporary preview, not a new reading position.
      // Keep this guard at the single write entry point as a final safety net for
      // relocated/resize events that may arrive while the quote is being shown.
      if (highlightVisitRef.current) return;
      const now = Date.now();
      const normalized = {
        ...next,
        progress: reachedEnd ? 100 : Math.min(next.progress, 99),
      };
      const elapsed = readingClock.current.capture(now);
      const completing = reachedEnd && !completed.current;
      if (completing) {
        readingClock.current.pause(now);
        completed.current = true;
        setIsCompleted(true);
        finishedReadingTime.current = elapsed;
        setReadingTime(elapsed);
      }
      persistedReadingTime.current = Math.max(
        persistedReadingTime.current,
        elapsed,
      );
      current.current = normalized;
      setPosition(normalized);
      setSaveState('Saving…');
      writeQueue.current = writeQueue.current
        .catch(() => {})
        .then(async () => {
          const updated = await updateBook(initial.current.id, (latest) => {
            const wasFinished = isBookFinished(latest);
            const totalReadingTime = Math.max(
              latest.readingTimeMs ?? 0,
              elapsed,
            );
            const timeAdded = Math.max(
              0,
              totalReadingTime - (latest.readingTimeMs ?? 0),
            );
            return {
              position: normalized,
              lastRead: now,
              readingTimeMs: totalReadingTime,
              readingActivity:
                timeAdded || pagesRead
                  ? addReadingActivity(
                      latest.readingActivity,
                      localDayKey(now),
                      timeAdded,
                      pagesRead,
                    )
                  : latest.readingActivity,
              ...((reachedEnd || wasFinished) && {
                completedAt: latest.completedAt ?? now,
              }),
              ...(completing &&
                !wasFinished && {
                  finishedReadingTimeMs: totalReadingTime,
                }),
              ...(initial.current.format === 'epub'
                ? { chapterHistoryVersion: CHAPTER_HISTORY_VERSION }
                : {}),
            };
          });
          completed.current = isBookFinished(updated);
          setIsCompleted(completed.current);
          finishedReadingTime.current = updated.finishedReadingTimeMs;
          callback.current(updated);
          if (current.current === normalized && !layoutReflow.current.pending)
            setSaveState('Place saved');
        })
        .catch(() => {
          if (current.current === normalized && !layoutReflow.current.pending)
            setSaveState('Could not save — check storage');
        });
    },
    [],
  );

  const flushReadingTime = useCallback((pause = false) => {
    const now = Date.now();
    if (pause) readingClock.current.pause(now);
    else readingClock.current.capture(now);
    const elapsed = readingClock.current.totalMs;
    setReadingTime(elapsed);
    if (elapsed <= persistedReadingTime.current || completed.current) return;
    persistedReadingTime.current = elapsed;
    writeQueue.current = writeQueue.current
      .catch(() => {})
      .then(async () => {
        const updated = await updateBook(initial.current.id, (latest) => {
          const totalReadingTime = Math.max(latest.readingTimeMs ?? 0, elapsed);
          const timeAdded = Math.max(
            0,
            totalReadingTime - (latest.readingTimeMs ?? 0),
          );
          return {
            readingTimeMs: totalReadingTime,
            readingActivity: timeAdded
              ? addReadingActivity(
                  latest.readingActivity,
                  localDayKey(now),
                  timeAdded,
                )
              : latest.readingActivity,
          };
        });
        callback.current(updated);
      });
  }, []);

  useEffect(() => {
    if (loading || panel || picture || isCompleted) {
      if (!loading) flushReadingTime(true);
      return;
    }
    const clock = readingClock.current;
    clock.start(Date.now());
    const activity = () => {
      if (document.visibilityState !== 'visible') return;
      clock.activity(Date.now());
      setReadingTime(clock.totalMs);
    };
    const visibility = () => {
      if (document.visibilityState === 'visible') clock.start(Date.now());
      else flushReadingTime(true);
    };
    const interval = window.setInterval(() => {
      clock.capture(Date.now());
      setReadingTime(clock.totalMs);
      if (clock.totalMs - persistedReadingTime.current >= 30_000)
        flushReadingTime();
    }, 10_000);
    document.addEventListener('visibilitychange', visibility);
    const pageHide = () => flushReadingTime(true);
    window.addEventListener('pagehide', pageHide);
    for (const event of ['pointerdown', 'touchstart', 'keydown'] as const)
      window.addEventListener(event, activity, { passive: true });
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', pageHide);
      for (const event of ['pointerdown', 'touchstart', 'keydown'] as const)
        window.removeEventListener(event, activity);
      flushReadingTime(true);
    };
  }, [loading, panel, picture, isCompleted, flushReadingTime]);

  useEffect(() => {
    try {
      const raw = JSON.parse(
        localStorage.getItem('leaf-reading-settings') || '{}',
      );
      const saved = normalizeReadingPreferences(raw);
      setTheme(saved.theme);
      setFontSize(saved.fontSize);
      setFont(saved.font);
      setSpacing(saved.spacing);
      setMargin(saved.margin);
      setAlignment(saved.alignment);
      setBrightness(saved.brightness);
      setPageTurnsLocked(saved.pageTurnsLocked);
      setPageTurn(saved.pageTurn);
      setHaptics(saved.haptics);
    } catch {
      /* Optional preferences. */
    }
    let cancelled = false;
    let loadingTask: PDFDocumentLoadingTask | undefined;
    let localBook: Book | undefined;
    const contentListeners = new Map<Contents, () => void>();
    const renderedContents = epubContents.current;
    const timer = setTimeout(() => {
      if (!cancelled)
        setError(
          'This book is taking too long to open. Return to the library and try a smaller or different file.',
        );
    }, 45000);
    async function open() {
      try {
        const file = await getFile(initial.current.id);
        if (cancelled) return;
        if (initial.current.format === 'txt') {
          const text = (await file.text()).replace(/\r\n?/g, '\n');
          const parts = splitText(text);
          if (cancelled) return;
          setTextPages(parts);
          setTotal(parts.length);
          setPage(
            Math.min(
              parts.length,
              Math.max(1, Number(initial.current.position.location) || 1),
            ),
          );
          setLoading(false);
        } else if (initial.current.format === 'pdf') {
          const pdfjs = await import('pdfjs-dist');
          const worker =
            await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
          pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
          if (cancelled) return;
          loadingTask = pdfjs.getDocument({
            data: await file.arrayBuffer(),
            cMapUrl: '/pdf-assets/cmaps/',
            cMapPacked: true,
            standardFontDataUrl: '/pdf-assets/standard_fonts/',
            wasmUrl: '/pdf-assets/wasm/',
          });
          loadingTask.onPassword = () => {
            if (!cancelled) {
              setError(
                'Password-protected PDFs are not supported in this prototype. Import an unlocked copy.',
              );
              setLoading(false);
            }
            void loadingTask?.destroy();
          };
          const document = await loadingTask.promise;
          if (cancelled) {
            await loadingTask.destroy();
            return;
          }
          pdf.current = document;
          setTotal(document.numPages);
          setPage(
            Math.min(
              document.numPages,
              Math.max(1, Number(initial.current.position.location) || 1),
            ),
          );
          setLoading(false);
        } else {
          const [{ Book: EpubBook }, bytes] = await Promise.all([
            import('epubjs'),
            prepareEpub(await file.arrayBuffer()),
          ]);
          if (cancelled || !mount.current) return;
          localBook = new EpubBook({ replacements: 'blobUrl' });
          epub.current = localBook;
          await localBook.open(bytes, 'binary');
          await localBook.ready;
          reflowableEpub.current =
            localBook.packaging.metadata.layout !== 'pre-paginated';
          if (cancelled || !mount.current) return;
          const indexedChapters = await chapterIndex(localBook);
          if (cancelled || !mount.current) return;
          setChapters(indexedChapters);
          chapterData.current = indexedChapters;
          requestedCfi.current = initial.current.position.location || undefined;
          const r = localBook.renderTo(mount.current, {
            width: '100%',
            height: '100%',
            spread: 'none',
            flow: 'paginated',
            allowScriptedContent: false,
          });
          rendition.current = r;
          r.hooks.content.register((contents: Contents) => {
            const doc = contents.document;
            renderedContents.add(contents);
            const shiftStyle = doc.createElement('style');
            shiftStyle.textContent = PAGE_SHIFT_CSS;
            doc.head.appendChild(shiftStyle);
            const disposeTaps = bindReaderTaps(doc, {
              enabled: () => !interaction.current.blocked,
              canTurn: () => !pageTurnsLockedRef.current,
              bounds: () => {
                // A paginated EPUB iframe can be wider than the visible page.
                const frame =
                  contents.window.frameElement?.getBoundingClientRect();
                const area = mount.current?.getBoundingClientRect();
                return {
                  left: (area?.left ?? 0) - (frame?.left ?? 0),
                  width: area?.width ?? contents.window.innerWidth,
                };
              },
              turn: (direction) => void turnRef.current(direction),
              center: toggleControls,
              image: (image) => setPicture(image),
            });
            let selectionTimer = 0;
            const captureSelection = () => {
              window.clearTimeout(selectionTimer);
              selectionTimer = window.setTimeout(() => {
                const selection = contents.window.getSelection();
                if (
                  !selection ||
                  selection.rangeCount === 0 ||
                  selection.isCollapsed
                )
                  return;
                try {
                  queueHighlight(
                    contents.cfiFromRange(selection.getRangeAt(0)),
                    contents,
                  );
                } catch {
                  /* Ignore a selection that disappeared during iOS handle movement. */
                }
              }, 350);
            };
            // epub.js normally forwards its own `selected` event. WKWebView can
            // omit that event after native selection handles are used, so read
            // the completed iframe selection directly as a fallback.
            doc.addEventListener('selectionchange', captureSelection, {
              passive: true,
            });
            doc.addEventListener('touchend', captureSelection, {
              passive: true,
            });
            doc.addEventListener('mouseup', captureSelection, {
              passive: true,
            });
            const selectionPoll = window.setInterval(captureSelection, 400);
            contentListeners.set(contents, () => {
              disposeTaps();
              window.clearTimeout(selectionTimer);
              window.clearInterval(selectionPoll);
              renderedContents.delete(contents);
              doc.removeEventListener('selectionchange', captureSelection);
              doc.removeEventListener('touchend', captureSelection);
              doc.removeEventListener('mouseup', captureSelection);
            });
          });
          r.hooks.unloaded.register((view: { contents?: Contents }) => {
            if (view.contents) {
              contentListeners.get(view.contents)?.();
              contentListeners.delete(view.contents);
            }
          });
          const colors = settings.current.colors;
          const typography = reflowableEpub.current
            ? {
                'font-family': `${FONT_STACKS[settings.current.font]} !important`,
                'letter-spacing': `${LETTER_SPACING[settings.current.font]} !important`,
                'line-height': `${LINE_HEIGHTS[settings.current.spacing]} !important`,
                'text-align': `${settings.current.alignment} !important`,
                'padding-left': `${PAGE_MARGINS[settings.current.margin]}px !important`,
                'padding-right': `${PAGE_MARGINS[settings.current.margin]}px !important`,
                'margin-left': '0 !important',
                'margin-right': '0 !important',
                'box-sizing': 'border-box !important',
              }
            : {};
          r.themes.default({
            body: {
              color: `${colors.fg} !important`,
              background: `${colors.bg} !important`,
              ...typography,
            },
            ...(reflowableEpub.current
              ? {
                  p: {
                    'font-size': 'inherit !important',
                    'font-family': 'inherit !important',
                    'letter-spacing': 'inherit !important',
                    'line-height': 'inherit !important',
                    'text-align': 'inherit !important',
                  },
                }
              : {}),
          });
          if (reflowableEpub.current)
            r.themes.fontSize(`${settings.current.fontSize}px`);
          r.on('relocated', (loc: Location) => {
            if (
              cancelled ||
              !epubReady.current ||
              navigationPending.current ||
              layoutReflow.current.pending
            )
              return;
            setAtStart(loc.atStart);
            setAtEnd(loc.atEnd);
            let sectionCount = 0;
            localBook?.spine.each(() => {
              sectionCount++;
            });
            const requested = requestedCfi.current ?? current.current.location;
            if (recordHighlightVisitLocation(loc, requested)) return;
            requestedCfi.current = undefined;
            const next = positionForEpub(
              loc,
              indexedChapters,
              sectionCount,
              requested,
              settings.current.fontSize,
            );
            const moved = next.location !== current.current.location;
            if (!moved) next.progress = current.current.progress;
            save(next, moved && loc.atEnd);
          });
          const openHighlights = () => setPanel('highlights');
          for (const highlight of initial.current.highlights || [])
            r.annotations.add(
              'highlight',
              highlight.cfiRange,
              { id: highlight.id },
              openHighlights,
              'leaf-highlight',
              highlightStyles(highlight.color),
            );
          r.on('selected', (cfiRange: string, contents: Contents) => {
            queueHighlight(cfiRange, contents);
          });
          r.on('displayError', () => {
            if (!cancelled)
              setError(
                'This part of the EPUB could not be displayed. Try a different chapter.',
              );
          });
          r.on('keydown', (event: KeyboardEvent) => {
            if (interaction.current.blocked || pageTurnsLockedRef.current)
              return;
            if (event.key === 'ArrowRight') {
              event.preventDefault();
              void turnRef.current(1);
            }
            if (event.key === 'ArrowLeft') {
              event.preventDefault();
              void turnRef.current(-1);
            }
          });
          // Opening reports are provisional until the saved CFI has been
          // displayed in the final toolbar-sized viewport. Never fall back to
          // the beginning and overwrite a saved place if restoration fails.
          const resume = initial.current.position.location || undefined;
          navigationPending.current = true;
          try {
            let restored = await restoreEpubLocation(r, resume, () => ({
              width: cancelled ? 0 : (mount.current?.clientWidth ?? 0),
              height: cancelled ? 0 : (mount.current?.clientHeight ?? 0),
            }));
            if (cancelled) return;
            // Start the reopened page at the saved line, as after a resize,
            // and keep that line for later Focus or text-size changes.
            if (resume && reflowableEpub.current) {
              screenAnchor.current = resume;
              await displayAtLine(r, resume, renderedContents, true);
              if (cancelled) return;
              restored = await reportLatestLocation(r);
            }
            let sectionCount = 0;
            localBook.spine.each(() => sectionCount++);
            save(
              positionForEpub(
                restored,
                indexedChapters,
                sectionCount,
                resume,
                settings.current.fontSize,
              ),
              restored.atEnd,
            );
            requestedCfi.current = undefined;
            epubReady.current = true;
            setAtStart(restored.atStart);
            setAtEnd(restored.atEnd);
            setLoading(false);
          } finally {
            navigationPending.current = false;
          }
        }
      } catch (e) {
        if (!cancelled) {
          setError(errorMessage(e));
          setLoading(false);
        }
      } finally {
        clearTimeout(timer);
      }
    }
    void open();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      for (const dispose of contentListeners.values()) dispose();
      contentListeners.clear();
      renderedContents.clear();
      rendition.current = null;
      epubReady.current = false;
      epub.current = null;
      pdf.current = null;
      if (localBook) {
        try {
          localBook.destroy();
        } catch {
          /* Partially opened book. */
        }
      }
      if (loadingTask) void loadingTask.destroy();
    };
  }, [queueHighlight, recordHighlightVisitLocation, save, toggleControls]);

  useEffect(() => {
    try {
      localStorage.setItem(
        'leaf-reading-settings',
        JSON.stringify({
          version: READING_PREFERENCES_VERSION,
          theme,
          fontSize,
          font,
          spacing,
          margin,
          alignment,
          brightness,
          pageTurnsLocked,
          pageTurn,
          haptics,
        }),
      );
    } catch {
      /* Reading still works without preferences. */
    }
  }, [
    theme,
    fontSize,
    font,
    spacing,
    margin,
    alignment,
    brightness,
    pageTurnsLocked,
    pageTurn,
    haptics,
  ]);

  useEffect(() => {
    let cancelled = false;
    let keepAwake: (typeof import('@capacitor-community/keep-awake'))['KeepAwake'];
    const apply = async () => {
      try {
        ({ KeepAwake: keepAwake } =
          await import('@capacitor-community/keep-awake'));
        const { isSupported } = await keepAwake.isSupported();
        if (cancelled || !isSupported) return;
        if (document.visibilityState === 'visible') await keepAwake.keepAwake();
        else await keepAwake.allowSleep();
      } catch {
        /* The web preview and unsupported devices can use normal auto-lock. */
      }
    };
    const visibility = () => void apply();
    void apply();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', visibility);
      if (keepAwake) void keepAwake.allowSleep().catch(() => {});
    };
  }, []);

  useEffect(() => {
    const r = rendition.current;
    if (!r) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const reflow = async () => {
      if (cancelled || rendition.current !== r) return;
      if (!epubReady.current) return;
      if (navigationPending.current || layoutReflow.current.pending) {
        timer = setTimeout(() => void reflow(), 80);
        return;
      }
      navigationPending.current = true;
      setTurning(true);
      // Keep the line the reader is looking at, as for a resize: a text size
      // change must not jump to the paragraph where the page's saved place
      // happens to start, or to a page chosen before the new layout settles.
      const area = mount.current?.getBoundingClientRect();
      screenAnchor.current ??= area
        ? firstVisibleTextCfi(epubContents.current, area)
        : undefined;
      clearPageShift(epubContents.current);
      const previous =
        highlightVisitRef.current?.current.location ?? current.current.location;
      const target = screenAnchor.current ?? previous;
      try {
        r.themes.override('color', pageFg, true);
        r.themes.override('background', pageBg, true);
        if (reflowableEpub.current) {
          r.themes.override('font-family', FONT_STACKS[font], true);
          r.themes.override('letter-spacing', LETTER_SPACING[font], true);
          r.themes.override('line-height', String(LINE_HEIGHTS[spacing]), true);
          r.themes.override('text-align', alignment, true);
          r.themes.override('padding-left', `${PAGE_MARGINS[margin]}px`, true);
          r.themes.override('padding-right', `${PAGE_MARGINS[margin]}px`, true);
          r.themes.fontSize(`${fontSize}px`);
        }
        if (target)
          await displayAtLine(
            r,
            target,
            epubContents.current,
            reflowableEpub.current && screenAnchor.current === target,
          );
        const reported = await reportLatestLocation(r);
        if (!cancelled) {
          let count = 0;
          epub.current?.spine.each(() => count++);
          requestedCfi.current = previous;
          setAtStart(reported.atStart);
          setAtEnd(reported.atEnd);
          if (!recordHighlightVisitLocation(reported, previous))
            save(
              positionAfterReflow(
                reported,
                current.current,
                chapterData.current,
                count,
                fontSize,
              ),
            );
          requestedCfi.current = undefined;
        }
      } catch {
        if (!cancelled)
          setError(
            'Could not finish resizing the text. Try adjusting the text size again.',
          );
      } finally {
        navigationPending.current = false;
        if (rendition.current === r) setTurning(false);
      }
    };
    // Coalesce rapid size changes and only save the final, repaginated location.
    timer = setTimeout(() => void reflow(), 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    pageBg,
    pageFg,
    fontSize,
    font,
    spacing,
    margin,
    alignment,
    recordHighlightVisitLocation,
    save,
  ]);

  useEffect(() => {
    if (book.format === 'epub' || loading || !total) return;
    const pagesRead = pageTurnDelta.current;
    pageTurnDelta.current = 0;
    save(
      {
        location: String(page),
        label: `Page ${page} of ${total}`,
        progress: Math.round((page / total) * 100),
      },
      page >= total,
      pagesRead,
    );
    setAtStart(page <= 1);
    setAtEnd(page >= total);
    setPageInput(String(page));
    mount.current?.scrollTo(0, 0);
  }, [page, total, loading, book.format, save]);

  useEffect(() => {
    if (book.format === 'pdf' || !mount.current) return;
    const area = mount.current;
    return bindReaderTaps(area, {
      enabled: () => !interaction.current.blocked,
      canTurn: () => !pageTurnsLockedRef.current,
      bounds: () => area.getBoundingClientRect(),
      turn: (direction) => void turnRef.current(direction),
      center: toggleControls,
    });
  }, [book.format, toggleControls]);

  useEffect(() => {
    if (!mount.current) return;
    return bindNativeReaderTaps(mount.current, {
      enabled: () => !interaction.current.blocked,
      canTurn: () =>
        !pageTurnsLockedRef.current && (book.format !== 'pdf' || zoom <= 1),
      turn: (direction) => void turnRef.current(direction),
      center: toggleControls,
      image: (image) => setPicture(image),
    });
  }, [book.format, zoom, toggleControls]);

  useEffect(() => {
    if (book.format !== 'epub' || !mount.current) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    // EPUB.js reloads the chapter to fit a new size. Fade the text out while
    // that happens so the blank and half-placed pages are never seen.
    const fadeText = (hidden: boolean) =>
      mount.current
        ?.querySelector('.epub-container')
        ?.classList.toggle('is-fitting', hidden);
    let latest = 0;
    const schedule = (delay = 160) => {
      if (!epubReady.current) return;
      const run = ++latest;
      if (!screenAnchor.current && mount.current)
        screenAnchor.current = firstVisibleTextCfi(
          epubContents.current,
          mount.current.getBoundingClientRect(),
        );
      layoutReflow.current.begin(
        highlightVisitRef.current?.current ?? current.current,
      );
      setSaveState('Fitting page…');
      fadeText(true);
      clearTimeout(timer);
      const resizeAtCurrentPage = async () => {
        const area = mount.current;
        const r = rendition.current;
        if (cancelled || !area || !r) return;
        if (!epubReady.current) {
          fadeText(false);
          return;
        }
        if (navigationPending.current) {
          timer = setTimeout(() => void resizeAtCurrentPage(), 80);
          return;
        }
        const snapshot = layoutReflow.current.snapshot();
        if (!snapshot) {
          fadeText(false);
          return;
        }
        const { anchor, revision } = snapshot;
        const previous = anchor.location;
        const target = screenAnchor.current ?? previous;
        navigationPending.current = true;
        setTurning(true);
        try {
          clearPageShift(epubContents.current);
          resizeEpubAt(
            r,
            area.clientWidth,
            area.clientHeight,
            target || undefined,
          );
          if (target)
            await displayAtLine(
              r,
              target,
              epubContents.current,
              reflowableEpub.current && screenAnchor.current === target,
            );
          const reported = await reportLatestLocation(r);
          if (
            !cancelled &&
            rendition.current === r &&
            layoutReflow.current.finish(revision)
          ) {
            let sectionCount = 0;
            epub.current?.spine.each(() => sectionCount++);
            requestedCfi.current = previous;
            setAtStart(reported.atStart);
            setAtEnd(reported.atEnd);
            if (!recordHighlightVisitLocation(reported, previous))
              save(
                positionAfterReflow(
                  reported,
                  anchor,
                  chapterData.current,
                  sectionCount,
                  settings.current.fontSize,
                ),
              );
            requestedCfi.current = undefined;
          }
        } catch {
          if (!cancelled && layoutReflow.current.finish(revision)) {
            setSaveState('Page fitting failed — place kept');
            setError(
              'The page could not be fitted to the screen. Your saved place is unchanged.',
            );
          }
        } finally {
          navigationPending.current = false;
          if (!cancelled && rendition.current === r) setTurning(false);
          // A newer size is already waiting: stay hidden until it is done.
          if (run === latest) fadeText(false);
        }
      };
      timer = setTimeout(() => void resizeAtCurrentPage(), delay);
    };
    const observer = new ResizeObserver(() => schedule());
    observer.observe(mount.current);
    return () => {
      cancelled = true;
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [book.format, recordHighlightVisitLocation, save]);

  // Page-turn animation, skipped with Reduce Motion. EPUB.js measures the
  // reading place from on-screen positions, so a slide must never run while
  // a place is measured: turns finish any slide first, dim the new page while
  // its place is read, and only then slide it in.
  function pageTurnFramesFor(direction: -1 | 1) {
    return matchMedia('(prefers-reduced-motion: reduce)').matches
      ? null
      : pageTurnFrames(pageTurn, direction);
  }
  function finishPageAnimation() {
    for (const animation of mount.current?.getAnimations() ?? [])
      animation.finish();
  }
  function dimTurningPage(direction: -1 | 1) {
    const frames = pageTurnFramesFor(direction);
    if (frames && mount.current)
      mount.current.style.opacity = String(frames[0].opacity);
  }
  function animatePageIn(direction: -1 | 1) {
    const area = mount.current;
    if (!area) return;
    area.style.opacity = '';
    const frames = pageTurnFramesFor(direction);
    if (frames)
      area.animate(frames, {
        duration: PAGE_TURN_MS,
        easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)',
      });
  }
  async function turn(direction: -1 | 1) {
    if (
      loading ||
      turning ||
      closing ||
      panel ||
      picture ||
      pageTurnsLockedRef.current ||
      navigationPending.current ||
      layoutReflow.current.pending ||
      (direction < 0 && atStart) ||
      (direction > 0 && atEnd)
    )
      return;
    if (document.visibilityState === 'visible' && !completed.current)
      readingClock.current.activity(Date.now());
    setError('');
    requestedCfi.current = undefined;
    screenAnchor.current = undefined;
    clearPageSlide(epubContents.current);
    finishPageAnimation();
    if (book.format === 'epub') {
      setTurning(true);
      navigationPending.current = true;
      try {
        dimTurningPage(direction);
        await (direction > 0
          ? rendition.current?.next()
          : rendition.current?.prev());
        if (haptics) hapticTap('turn');
        if (rendition.current) {
          const location = await reportLatestLocation(rendition.current);
          animatePageIn(direction);
          if (!recordHighlightVisitLocation(location)) {
            persistEpubLocation(location, undefined, direction > 0 ? 1 : 0);
            await writeQueue.current;
          }
        }
      } catch {
        setError('Could not turn this page. Try the chapter list.');
      } finally {
        if (mount.current) mount.current.style.opacity = '';
        navigationPending.current = false;
        setTurning(false);
      }
    } else {
      if (direction > 0) pageTurnDelta.current++;
      if (haptics) hapticTap('turn');
      textTurn.current = direction;
      setPage((p) => Math.max(1, Math.min(total, p + direction)));
    }
  }
  useLayoutEffect(() => {
    if (textTurn.current === null) return;
    animatePageIn(textTurn.current);
    textTurn.current = null;
  }, [page]); // oxlint-disable-line react-hooks/exhaustive-deps -- animates only after a text page turn
  const turnRef = useRef(turn);
  useEffect(() => {
    turnRef.current = turn;
  });
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !controlsVisible && !panel && !picture) {
        event.preventDefault();
        setReaderControls(true);
        return;
      }
      if (
        panel ||
        picture ||
        pageTurnsLockedRef.current ||
        (zoom > 1 &&
          event.target instanceof Element &&
          event.target.closest('.zoom-viewport')) ||
        (event.target instanceof HTMLElement &&
          ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(
            event.target.tagName,
          ))
      )
        return;
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        void turnRef.current(1);
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        void turnRef.current(-1);
      }
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [panel, picture, zoom, controlsVisible, setReaderControls]);

  const marked = book.bookmarks.some(
    (mark) => mark.location === position.location,
  );
  async function toggleBookmark() {
    if (
      !position.location ||
      loading ||
      turning ||
      closing ||
      navigationPending.current ||
      layoutReflow.current.pending
    )
      return;
    try {
      await writeQueue.current;
      const bookmarks = marked
        ? book.bookmarks.filter((m) => m.location !== position.location)
        : [
            ...book.bookmarks,
            {
              ...position,
              id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
              createdAt: Date.now(),
            },
          ];
      callback.current(await updateBook(book.id, { bookmarks }));
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  function clearPendingHighlight() {
    selectedContents.current?.window.getSelection()?.removeAllRanges();
    selectedContents.current = null;
    pendingHighlightRef.current = null;
    pendingHighlightRange.current = null;
    setPendingHighlight(null);
  }
  async function saveHighlight(
    draft: Highlight | null,
    color: HighlightColor = highlightTint,
  ) {
    if (!draft) return;
    const highlight = { ...draft, color };
    setHighlightTint(color);
    rememberHighlightColor(color);
    try {
      await writeQueue.current;
      const updated = await updateBook(book.id, (stored) => ({
        highlights: (stored.highlights || []).some(
          (item) => item.cfiRange === highlight.cfiRange,
        )
          ? stored.highlights || []
          : [...(stored.highlights || []), highlight],
      }));
      const savedHighlights = updated.highlights || [];
      setHighlights(savedHighlights);
      callback.current(updated);
      if (
        savedHighlights.some((item) => item.id === highlight.id) &&
        rendition.current
      )
        rendition.current.annotations.add(
          'highlight',
          highlight.cfiRange,
          { id: highlight.id },
          () => setPanel('highlights'),
          'leaf-highlight',
          highlightStyles(color),
        );
      clearPendingHighlight();
      if (haptics) hapticTap('saved');
      return savedHighlights.find(
        (item) => item.cfiRange === highlight.cfiRange,
      );
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  async function savePendingHighlight(color?: HighlightColor) {
    await saveHighlight(pendingHighlightRef.current, color);
  }
  // Note on the highlight bar: save the highlight, then write its note.
  async function savePendingHighlightWithNote() {
    const saved = await saveHighlight(pendingHighlightRef.current);
    if (!saved) return;
    setHighlightFilter('all');
    startNote(saved);
    setPanel('highlights');
  }
  function startNote(highlight: Highlight) {
    setRecoloring(null);
    setNoteDraft(highlight.note ?? '');
    setEditingNote(highlight.id);
  }
  async function saveNote(highlight: Highlight, note: string) {
    try {
      const updated = await updateBook(book.id, (stored) => ({
        highlights: (stored.highlights || []).map((item) =>
          item.id === highlight.id ? withNote(item, note) : item,
        ),
      }));
      setHighlights(updated.highlights || []);
      callback.current(updated);
      setEditingNote(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  function captureCurrentEpubSelection() {
    for (const contents of epubContents.current) {
      const selection = contents.window.getSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed)
        continue;
      try {
        const highlight = queueHighlight(
          contents.cfiFromRange(selection.getRangeAt(0)),
          contents,
        );
        if (highlight) return highlight;
      } catch {
        /* Continue in case another rendered EPUB frame owns the selection. */
      }
    }
    return pendingHighlightRef.current;
  }
  function highlightOrOpenSaved() {
    const highlight = captureCurrentEpubSelection();
    if (highlight) void saveHighlight(highlight);
    else setPanel('highlights');
  }
  async function deleteHighlight(highlight: Highlight) {
    try {
      const updated = await updateBook(book.id, (stored) => ({
        highlights: (stored.highlights || []).filter(
          (item) => item.id !== highlight.id,
        ),
      }));
      rendition.current?.annotations.remove(highlight.cfiRange, 'highlight');
      setHighlights(updated.highlights || []);
      callback.current(updated);
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  async function recolorHighlight(highlight: Highlight, color: HighlightColor) {
    setRecoloring(null);
    setEditingNote(null);
    if (highlightColor(highlight.color) === color) return;
    try {
      const updated = await updateBook(book.id, (stored) => ({
        highlights: (stored.highlights || []).map((item) =>
          item.id === highlight.id ? { ...item, color } : item,
        ),
      }));
      const r = rendition.current;
      if (r) {
        r.annotations.remove(highlight.cfiRange, 'highlight');
        r.annotations.add(
          'highlight',
          highlight.cfiRange,
          { id: highlight.id },
          () => setPanel('highlights'),
          'leaf-highlight',
          highlightStyles(color),
        );
      }
      setHighlights(updated.highlights || []);
      callback.current(updated);
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  async function goTo(location: string, temporaryHighlight = false) {
    if (navigationPending.current || layoutReflow.current.pending || closing)
      return;
    if (document.visibilityState === 'visible' && !completed.current)
      readingClock.current.activity(Date.now());
    setError('');
    setPanel(null);
    screenAnchor.current = undefined;
    clearPageSlide(epubContents.current);
    finishPageAnimation();
    if (!temporaryHighlight) updateHighlightVisit(null);
    try {
      if (book.format === 'epub' && rendition.current) {
        setTurning(true);
        navigationPending.current = true;
        requestedCfi.current = location.startsWith('epubcfi(')
          ? location
          : undefined;
        await rendition.current.display(location);
        const reported = await reportLatestLocation(rendition.current);
        if (!recordHighlightVisitLocation(reported, requestedCfi.current)) {
          persistEpubLocation(reported, requestedCfi.current);
          await writeQueue.current;
        }
        const details = current.current.epubPage;
        if (
          details &&
          book.bookmarks.some(
            (mark) => mark.location === location && !mark.epubPage,
          )
        ) {
          callback.current(
            await updateBook(book.id, (stored) => ({
              bookmarks: stored.bookmarks.map((mark) =>
                mark.location === location && !mark.epubPage
                  ? { ...mark, epubPage: details }
                  : mark,
              ),
            })),
          );
        }
      } else setPage(Math.max(1, Math.min(total, Number(location) || 1)));
    } catch {
      if (temporaryHighlight) updateHighlightVisit(null);
      setError('This saved location could not be opened.');
    } finally {
      navigationPending.current = false;
      setTurning(false);
    }
  }
  async function visitHighlight(highlight: Highlight) {
    // Let the real reading position finish writing before opening a temporary
    // quote preview. Nothing shown during the visit may enter that write queue.
    await writeQueue.current.catch(() => {});
    const returnTo = highlightVisitRef.current?.returnTo ?? current.current;
    if (!highlightVisitRef.current) {
      const area = mount.current?.getBoundingClientRect();
      visitReturnLine.current =
        screenAnchor.current ??
        (area ? firstVisibleTextCfi(epubContents.current, area) : undefined);
    }
    updateHighlightVisit(beginHighlightVisit(returnTo, highlight));
    await goTo(highlight.location, true);
  }
  async function returnFromHighlight() {
    const visit = highlightVisitRef.current;
    const reader = rendition.current;
    if (
      !visit ||
      !reader ||
      navigationPending.current ||
      layoutReflow.current.pending ||
      closing
    )
      return;
    setTurning(true);
    navigationPending.current = true;
    setError('');
    screenAnchor.current = undefined;
    clearPageSlide(epubContents.current);
    try {
      const destination = finishHighlightVisit(visit, 'return');
      requestedCfi.current = destination.location;
      // Going back to another chapter re-renders it; show the remembered line
      // once the new layout settles, at the top of the page, as for a resize.
      const line = visitReturnLine.current ?? destination.location;
      screenAnchor.current = visitReturnLine.current;
      await displayAtLine(
        reader,
        line,
        epubContents.current,
        reflowableEpub.current && !!visitReturnLine.current,
      );
      visitReturnLine.current = undefined;
      const reported = await reportLatestLocation(reader);
      setAtStart(reported.atStart);
      setAtEnd(reported.atEnd);
      current.current = destination;
      setPosition(destination);
      updateHighlightVisit(null);
      requestedCfi.current = undefined;
      setSaveState('Place saved');
    } catch {
      setError('Your saved reading spot could not be reopened.');
    } finally {
      navigationPending.current = false;
      setTurning(false);
    }
  }
  async function continueFromHighlight() {
    const visit = highlightVisitRef.current;
    const reader = rendition.current;
    if (
      !visit ||
      !reader ||
      navigationPending.current ||
      layoutReflow.current.pending ||
      closing
    )
      return;
    setTurning(true);
    navigationPending.current = true;
    setError('');
    try {
      const destination = finishHighlightVisit(visit, 'continue');
      const reported = await reportLatestLocation(reader);
      updateHighlightVisit(null);
      // Save the first line on screen, so reopening shows this same page
      // rather than starting at the highlighted passage.
      const area = mount.current?.getBoundingClientRect();
      const line = area
        ? firstVisibleTextCfi(epubContents.current, area)
        : undefined;
      visitReturnLine.current = undefined;
      screenAnchor.current = line;
      persistEpubLocation(reported, line ?? destination.location);
      await writeQueue.current;
    } catch {
      setError('This spot could not be made your new reading place.');
    } finally {
      navigationPending.current = false;
      setTurning(false);
    }
  }
  function persistEpubLocation(
    location: Location,
    target?: string,
    pagesRead = 0,
  ) {
    let sectionCount = 0;
    epub.current?.spine.each(() => sectionCount++);
    setAtStart(location.atStart);
    setAtEnd(location.atEnd);
    save(
      positionForEpub(
        location,
        chapters,
        sectionCount,
        target,
        settings.current.fontSize,
      ),
      location.atEnd,
      pagesRead,
    );
    if (!target || requestedCfi.current === target)
      requestedCfi.current = undefined;
  }
  async function closeReader() {
    if (
      closing ||
      turning ||
      navigationPending.current ||
      layoutReflow.current.pending
    )
      return;
    setClosing(true);
    flushReadingTime(true);
    try {
      if (rendition.current && epubReady.current && !loading) {
        if (!highlightVisitRef.current) {
          navigationPending.current = true;
          requestedCfi.current = undefined;
          persistEpubLocation(
            await reportLatestLocation(rendition.current),
            current.current.location,
          );
        }
      } else if (book.format !== 'epub' && !loading && total) {
        const finalPage = Math.max(1, Math.min(total, page));
        save(
          {
            location: String(finalPage),
            label: `Page ${finalPage} of ${total}`,
            progress: Math.round((finalPage / total) * 100),
          },
          finalPage >= total,
        );
      }
      await writeQueue.current;
      onClose();
    } catch {
      setError(
        'Your current place has not finished saving. Please try returning to the library again.',
      );
    } finally {
      navigationPending.current = false;
      setClosing(false);
    }
  }

  const chapterStatus = chapterReadingStatus(chapters, position);
  // Color chips appear once two or more colors are in use; a filter whose
  // color is no longer used shows everything again.
  const highlightCounts = HIGHLIGHT_COLOR_NAMES.map(
    (color) =>
      [
        color,
        highlights.filter((item) => highlightColor(item.color) === color)
          .length,
      ] as const,
  ).filter(([, count]) => count > 0);
  const notedCount = highlights.filter((item) => item.note).length;
  const showHighlightFilters = highlightCounts.length > 1 || notedCount > 0;
  const activeHighlightFilter =
    (highlightFilter === 'notes' && notedCount > 0) ||
    highlightCounts.some(([color]) => color === highlightFilter)
      ? highlightFilter
      : 'all';
  const shownHighlights =
    activeHighlightFilter === 'all'
      ? highlights
      : activeHighlightFilter === 'notes'
        ? highlights.filter((item) => item.note)
        : highlights.filter(
            (item) => highlightColor(item.color) === activeHighlightFilter,
          );
  const remainingTime = estimatedTimeRemainingStatus(
    position.progress,
    readingTime,
  );

  return (
    <div
      ref={readerRoot}
      className={`reader reader-${theme} ${book.format === 'pdf' ? '' : 'reader-full-page'} ${controlsVisible ? '' : 'reader-focus'}`}
      aria-busy={loading}
    >
      <p id="reader-touch-help" className="sr-only">
        Tap the left or right side to turn pages. Tap the center to show or hide
        reading controls. Use the left and right arrow keys to turn pages and
        Escape to show hidden controls.
      </p>
      <output className="sr-only" aria-live="polite" aria-atomic="true">
        {loading
          ? 'Opening book'
          : `${position.label}. ${position.progress}% read.`}
      </output>
      <header
        ref={readerHeader}
        className="reader-header"
        aria-hidden={!controlsVisible}
        inert={!controlsVisible}
      >
        <button
          className="icon-button"
          onClick={() => void closeReader()}
          disabled={closing}
          aria-label="Back to library"
          title="Back to library"
        >
          <ArrowLeft size={21} />
        </button>
        <div className="reader-book-title">
          <h1>{book.title}</h1>
          <p>{book.author}</p>
        </div>
        <div className="reader-tools" role="toolbar" aria-label="Reader tools">
          <ThemePicker />
          {book.format === 'epub' && (
            <>
              <button
                className="icon-button"
                aria-label="Chapters"
                title="Chapters"
                disabled={loading}
                onClick={() => setPanel('chapters')}
              >
                <List size={20} />
              </button>
              <button
                className="icon-button"
                aria-label="Highlight selected text or view saved highlights"
                title="Highlight selected text or view saved highlights"
                disabled={loading}
                onPointerDown={() => void captureCurrentEpubSelection()}
                onClick={highlightOrOpenSaved}
              >
                <Highlighter size={20} />
              </button>
            </>
          )}
          <button
            className={`icon-button ${marked ? 'is-marked' : ''}`}
            aria-label={marked ? 'Remove bookmark here' : 'Bookmark this page'}
            title={marked ? 'Remove bookmark here' : 'Bookmark this page'}
            disabled={loading || !position.location}
            onClick={() => void toggleBookmark()}
          >
            <BookmarkIcon size={20} fill={marked ? 'currentColor' : 'none'} />
          </button>
          <button
            className="icon-button"
            aria-label="Reading settings"
            title="Reading settings"
            onClick={() => setPanel('settings')}
          >
            <Settings2 size={20} />
          </button>
          <button
            className={`icon-button ${pageTurnsLocked ? 'is-marked' : ''}`}
            aria-label={
              pageTurnsLocked ? 'Unlock page turns' : 'Lock page turns'
            }
            title={pageTurnsLocked ? 'Unlock page turns' : 'Lock page turns'}
            aria-pressed={pageTurnsLocked}
            disabled={loading}
            onClick={() => setPageTurnsLocked((locked) => !locked)}
          >
            <LockKeyhole size={20} />
          </button>
          <button
            ref={focusModeButton}
            className="icon-button"
            aria-label="Hide controls and focus on reading"
            title="Focus reading"
            aria-pressed={!controlsVisible}
            disabled={loading}
            onClick={toggleControls}
          >
            <EyeOff size={20} />
          </button>
        </div>
      </header>
      <div
        className="reader-focus-actions"
        role="toolbar"
        aria-label="Focus reading tools"
        data-hidden={focusTools ? undefined : ''}
        onPointerDown={() => {
          if (focusTools) return;
          focusToolsRevealedAt.current = Date.now();
          showFocusTools();
        }}
        onFocus={showFocusTools}
      >
        <button
          className={`reader-focus-lock ${pageTurnsLocked ? 'is-marked' : ''}`}
          aria-label={pageTurnsLocked ? 'Unlock page turns' : 'Lock page turns'}
          title={pageTurnsLocked ? 'Unlock page turns' : 'Lock page turns'}
          aria-pressed={pageTurnsLocked}
          onClick={() =>
            focusToolPressed() && setPageTurnsLocked((locked) => !locked)
          }
        >
          <LockKeyhole size={18} />
        </button>
        <button
          ref={showControlsButton}
          className="reader-show-controls"
          aria-label="Show reading controls"
          title="Show reading controls"
          onClick={() => focusToolPressed() && setReaderControls(true)}
        >
          <Eye size={18} />
          <span className="sr-only">Controls</span>
        </button>
      </div>
      {error && (
        <div className="reader-error" role="alert">
          {error}
          <button
            className="icon-button"
            aria-label="Dismiss error"
            onClick={() => setError('')}
          >
            <X size={16} />
          </button>
        </div>
      )}
      {highlightVisit && (
        <aside className="reader-highlight-visit" aria-live="polite">
          <span>
            <Highlighter size={15} /> Viewing a highlight. Your reading place is
            safe.
          </span>
          <div>
            <button
              className="text-button"
              onClick={() => void returnFromHighlight()}
            >
              Back to reading spot
            </button>
            <button
              className="secondary-button"
              onClick={() => void continueFromHighlight()}
            >
              Continue from here
            </button>
          </div>
        </aside>
      )}
      {pendingHighlight && (
        <dialog open className="reader-highlight-action" aria-live="polite">
          <span title={pendingHighlight.text}>{pendingHighlight.text}</span>
          <button
            className="text-button highlight-note-start"
            onClick={() => void savePendingHighlightWithNote()}
          >
            <StickyNote size={15} /> Note
          </button>
          <i className="row-break" aria-hidden="true" />
          <fieldset className="highlight-colors">
            <legend className="sr-only">Highlight color</legend>
            {HIGHLIGHT_COLOR_NAMES.map((color) => (
              <button
                key={color}
                className="highlight-color"
                aria-label={`Highlight in ${color}`}
                aria-pressed={color === highlightTint}
                style={{ background: HIGHLIGHT_COLORS[color] }}
                onClick={() => void savePendingHighlight(color)}
              />
            ))}
          </fieldset>
          <button
            className="text-button"
            onClick={() => void savePendingHighlight()}
          >
            <Highlighter size={16} /> Highlight
          </button>
          <button
            className="icon-button"
            aria-label="Cancel highlight"
            onClick={clearPendingHighlight}
          >
            <X size={16} />
          </button>
        </dialog>
      )}
      <section
        className={`reading-area ${book.format === 'txt' ? 'text-area' : book.format === 'pdf' ? 'pdf-area' : 'epub-area'}`}
        ref={mount}
        aria-label={`${book.title} reading page`}
        aria-describedby="reader-touch-help"
        aria-keyshortcuts="ArrowLeft ArrowRight Escape"
        style={{ background: colors.bg, color: colors.fg }}
      >
        {book.format === 'pdf' && !loading && pdf.current && (
          <PdfPage
            resetKey={zoomReset}
            key={page}
            document={pdf.current}
            page={page}
            zoom={zoom}
            onZoom={setZoom}
            onTurn={(direction) => {
              if (!interaction.current.blocked) void turnRef.current(direction);
            }}
            onCenter={toggleControls}
            onError={setError}
          />
        )}
        {book.format === 'txt' && !loading && (
          <article
            className="text-page"
            style={{
              fontSize,
              fontFamily: FONT_STACKS[font],
              letterSpacing: LETTER_SPACING[font],
              lineHeight: LINE_HEIGHTS[spacing],
              paddingLeft: PAGE_MARGINS[margin],
              paddingRight: PAGE_MARGINS[margin],
              textAlign: alignment,
            }}
          >
            <p className="chapter-kicker">{book.title}</p>
            {textPages[page - 1]?.split(/\n\n+/).map((paragraph, i) => (
              <p key={i}>{paragraph}</p>
            ))}
          </article>
        )}
        <div
          className="reading-dimmer"
          style={{ opacity: (100 - brightness) / 100 }}
          aria-hidden="true"
        />
      </section>
      {loading && !error && (
        <output className="reader-loading">
          <LoaderCircle className="spin" />
          <span>Opening your book…</span>
        </output>
      )}
      <div
        ref={readerFooter}
        className="reader-bottom"
        aria-hidden={!controlsVisible}
        inert={!controlsVisible}
      >
        <Progress
          aria-label="Reading progress"
          aria-valuetext={`${position.progress}% read`}
          value={position.progress}
        />
        {book.format === 'pdf' && !loading && (
          <ZoomControls zoom={zoom} onChange={changeZoom} />
        )}
        <div className="reader-navigation">
          <button
            className="icon-button"
            aria-label="Previous page"
            disabled={loading || atStart || pageTurnsLocked}
            onClick={() => void turn(-1)}
          >
            <ArrowLeft size={21} />
          </button>
          <div className="reading-position">
            {book.format !== 'epub' && total > 0 ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void goTo(pageInput);
                }}
              >
                <label>
                  Page{' '}
                  <input
                    aria-label="Go to page"
                    type="number"
                    min={1}
                    max={total}
                    value={pageInput}
                    onChange={(e) => setPageInput(e.target.value)}
                  />{' '}
                  of {total}
                </label>
                <button type="submit" className="text-button">
                  Go
                </button>
              </form>
            ) : (
              <>
                <span>{loading ? 'Getting ready' : position.label}</span>
                <span className="epub-page-counter">
                  {loading
                    ? 'Calculating pages…'
                    : epubPageLabel(position) ||
                      'Page details appear after opening this section'}
                </span>
              </>
            )}
            <small>
              <Check size={12} />
              {saveState} <span>· {position.progress}%</span>
              <span className="reader-time">
                · <Clock size={12} />
                {readingTimeStatus(
                  isCompleted,
                  isCompleted ? finishedReadingTime.current : readingTime,
                )}
              </span>
              {remainingTime && <span> · {remainingTime}</span>}
              {pageTurnsLocked && (
                <span className="reader-lock-status">
                  · <LockKeyhole size={12} /> Page turns locked
                </span>
              )}
            </small>
          </div>
          <button
            className="icon-button"
            aria-label="Next page"
            disabled={loading || atEnd || pageTurnsLocked}
            onClick={() => void turn(1)}
          >
            <ArrowRight size={21} />
          </button>
        </div>
        {book.format === 'epub' && chapterStatus.total > 0 && (
          <div className="reader-chapter-navigation">
            <button
              className="text-button"
              aria-label="Previous chapter"
              disabled={!chapterStatus.previous || loading}
              onClick={() =>
                chapterStatus.previous && void goTo(chapterStatus.previous.cfi)
              }
            >
              <ArrowLeft size={14} /> Previous chapter
            </button>
            <span>
              Chapter {chapterStatus.index} of {chapterStatus.total}
              {chapterStatus.progress !== undefined
                ? ` · ${chapterStatus.progress}% of chapter`
                : ''}
            </span>
            <button
              className="text-button"
              aria-label="Next chapter"
              disabled={!chapterStatus.next || loading}
              onClick={() =>
                chapterStatus.next && void goTo(chapterStatus.next.cfi)
              }
            >
              Next chapter <ArrowRight size={14} />
            </button>
          </div>
        )}
        <button
          className="saved-places-button"
          onClick={() => setPanel('bookmarks')}
        >
          <BookmarkIcon size={14} /> Saved places
          {book.bookmarks.length > 0 ? ` · ${book.bookmarks.length}` : ''}
        </button>
      </div>
      <Dialog
        open={panel !== null}
        onOpenChange={(open) => {
          if (!open) setPanel(null);
        }}
      >
        <DialogContent className="reader-dialog">
          <DialogTitle>
            {panel === 'settings'
              ? 'Make it your kind of reading'
              : panel === 'chapters'
                ? 'Contents'
                : panel === 'highlights'
                  ? 'Your highlights'
                  : 'Your saved places'}
          </DialogTitle>
          <DialogDescription>
            {panel === 'settings'
              ? 'A little adjustment goes a long way.'
              : panel === 'chapters'
                ? 'Jump to a chapter in this book.'
                : panel === 'highlights'
                  ? 'Return to passages you highlighted.'
                  : 'Bookmarks for this book, ready when you are.'}
          </DialogDescription>
          {panel === 'settings' && (
            <div className="settings-list">
              <p className="settings-note">Kayla’s Library {version}</p>
              <label htmlFor="page-color">
                Page color
                <Select
                  value={theme}
                  onValueChange={(value) => {
                    if (value) {
                      setTheme(value as ReadingTheme);
                    }
                  }}
                >
                  <SelectTrigger id="page-color">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="match">Match theme</SelectItem>
                    <SelectItem value="paper">Paper</SelectItem>
                    <SelectItem value="sepia">Sepia</SelectItem>
                  </SelectContent>
                </Select>
              </label>
              {book.format !== 'pdf' &&
              (book.format !== 'epub' || reflowableEpub.current) ? (
                <>
                  <label htmlFor="reading-font">
                    Font style
                    <Select
                      value={font}
                      onValueChange={(value) =>
                        value && setFont(value as ReadingFont)
                      }
                    >
                      <SelectTrigger id="reading-font">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="book">Book serif</SelectItem>
                        <SelectItem value="classic">Classic</SelectItem>
                        <SelectItem value="sans">Modern sans</SelectItem>
                        <SelectItem value="accessible">
                          Easy-read sans
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </label>
                  <div className="setting-row">
                    <span>Text size</span>
                    <div>
                      <button
                        className="icon-button"
                        disabled={fontSize <= 14}
                        aria-label="Smaller text"
                        onClick={() => setFontSize((size) => size - 2)}
                      >
                        <Minus size={17} />
                      </button>
                      <span>{fontSize}px</span>
                      <button
                        className="icon-button"
                        disabled={fontSize >= 40}
                        aria-label="Larger text"
                        onClick={() => setFontSize((size) => size + 2)}
                      >
                        <Plus size={17} />
                      </button>
                    </div>
                  </div>
                  <label htmlFor="line-spacing">
                    Line spacing
                    <Select
                      value={spacing}
                      onValueChange={(value) =>
                        value && setSpacing(value as ReadingSpacing)
                      }
                    >
                      <SelectTrigger id="line-spacing">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="compact">Compact</SelectItem>
                        <SelectItem value="comfortable">Comfortable</SelectItem>
                        <SelectItem value="airy">Airy</SelectItem>
                      </SelectContent>
                    </Select>
                  </label>
                  <label htmlFor="page-margins">
                    Page margins
                    <Select
                      value={margin}
                      onValueChange={(value) =>
                        value && setMargin(value as ReadingMargin)
                      }
                    >
                      <SelectTrigger id="page-margins">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="narrow">Narrow</SelectItem>
                        <SelectItem value="standard">Standard</SelectItem>
                        <SelectItem value="wide">Wide</SelectItem>
                      </SelectContent>
                    </Select>
                  </label>
                  <label htmlFor="text-alignment">
                    Text alignment
                    <Select
                      value={alignment}
                      onValueChange={(value) =>
                        value && setAlignment(value as ReadingAlignment)
                      }
                    >
                      <SelectTrigger id="text-alignment">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="left">Left</SelectItem>
                        <SelectItem value="justify">Justified</SelectItem>
                      </SelectContent>
                    </Select>
                  </label>
                </>
              ) : (
                book.format === 'pdf' && (
                  <ZoomControls zoom={zoom} onChange={changeZoom} />
                )
              )}
              {book.format === 'epub' && !reflowableEpub.current && (
                <p className="settings-note">
                  This illustrated EPUB uses a fixed page design, so its fonts,
                  spacing, and margins stay unchanged.
                </p>
              )}
              {book.format !== 'pdf' && (
                <label htmlFor="page-turn">
                  Page turn
                  <Select
                    value={pageTurn}
                    onValueChange={(value) =>
                      value && setPageTurn(value as ReadingPageTurn)
                    }
                  >
                    <SelectTrigger id="page-turn">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="slide">Slide</SelectItem>
                      <SelectItem value="fade">Fade</SelectItem>
                      <SelectItem value="none">Instant</SelectItem>
                    </SelectContent>
                  </Select>
                </label>
              )}
              <div className="setting-switch">
                <span id="haptic-feedback">
                  Haptic feedback
                  <small>A light tap on page turns and saved highlights</small>
                </span>
                <Switch
                  aria-labelledby="haptic-feedback"
                  checked={haptics}
                  onCheckedChange={(checked) => setHaptics(checked)}
                />
              </div>
              <div className="brightness-control">
                <div>
                  <span>Page brightness</span>
                  <output>{brightness}%</output>
                </div>
                <Slider
                  aria-label="Page brightness"
                  min={50}
                  max={100}
                  step={5}
                  value={[brightness]}
                  onValueChange={(value) =>
                    setBrightness(
                      (Array.isArray(value) ? value[0] : value) ?? 100,
                    )
                  }
                />
              </div>
              <p className="settings-note">
                {book.format === 'pdf'
                  ? 'Pinch to zoom up to 400%, then drag to pan. Fit width resets the page. Side taps turn pages only at 100% zoom; center taps always show or hide controls.'
                  : 'Tap the left or right side to turn a page. Tap the center to show or hide controls. Tap EPUB illustrations to enlarge them. Your place stays saved.'}
              </p>
              <p className="settings-note">
                Easy-read sans adds wider letter spacing. Reader controls use
                larger touch targets, clear keyboard focus, and your device’s
                reduced-motion preference.
              </p>
              {book.format === 'epub' && (
                <p className="settings-note">
                  EPUB screen pages are counted within each book section, not a
                  printed edition. Larger text creates more pages. Bookmarks
                  return to the exact passage even when page numbers change.
                </p>
              )}
            </div>
          )}
          {panel === 'chapters' && (
            <div className="chapter-list">
              {chapterStatus.current && (
                <p className="chapter-current-status">
                  <strong>{chapterStatus.current.label}</strong>
                  <span>
                    Chapter {chapterStatus.index} of {chapterStatus.total}
                    {chapterStatus.progress !== undefined
                      ? ` · ${chapterStatus.progress}% complete`
                      : ''}
                  </span>
                </p>
              )}
              {chapters.length ? (
                chapters.map((chapter, i) => (
                  <button
                    key={i}
                    style={{
                      paddingLeft: 12 + Math.min(chapter.depth, 4) * 14,
                    }}
                    onClick={() => void goTo(chapter.cfi)}
                    aria-current={
                      position.chapterCfi === chapter.cfi
                        ? 'location'
                        : undefined
                    }
                  >
                    {chapter.label || `Chapter ${i + 1}`}
                    <ArrowRight size={15} />
                  </button>
                ))
              ) : (
                <p>No table of contents in this EPUB.</p>
              )}
            </div>
          )}
          {panel === 'highlights' && showHighlightFilters && (
            <fieldset className="highlight-filters">
              <legend className="sr-only">Show highlights</legend>
              <button
                aria-pressed={activeHighlightFilter === 'all'}
                onClick={() => setHighlightFilter('all')}
              >
                All {highlights.length}
              </button>
              {highlightCounts.length > 1 &&
                highlightCounts.map(([color, count]) => (
                  <button
                    key={color}
                    aria-label={`Show ${color} highlights`}
                    aria-pressed={activeHighlightFilter === color}
                    onClick={() => setHighlightFilter(color)}
                  >
                    <i style={{ background: HIGHLIGHT_COLORS[color] }} />{' '}
                    {count}
                  </button>
                ))}
              {notedCount > 0 && (
                <button
                  aria-pressed={activeHighlightFilter === 'notes'}
                  onClick={() => setHighlightFilter('notes')}
                >
                  <StickyNote size={14} /> Notes {notedCount}
                </button>
              )}
            </fieldset>
          )}
          {panel === 'highlights' && (
            <div className="bookmark-list highlight-list">
              {highlights.length ? (
                shownHighlights.map((highlight) => (
                  <div
                    key={highlight.id}
                    className="highlight-item"
                    style={
                      {
                        '--highlight':
                          HIGHLIGHT_COLORS[highlightColor(highlight.color)],
                      } as CSSProperties
                    }
                  >
                    <button onClick={() => void visitHighlight(highlight)}>
                      <span>
                        <q>{highlight.text}</q>
                        <small>{highlight.label}</small>
                        {highlight.epubPage && (
                          <small>{epubPageLabel(highlight)}</small>
                        )}
                      </span>
                    </button>
                    <button
                      className="highlight-recolor"
                      aria-label={`Change color of highlight ${highlight.text}`}
                      aria-expanded={recoloring === highlight.id}
                      onClick={() => {
                        setEditingNote(null);
                        setRecoloring(
                          recoloring === highlight.id ? null : highlight.id,
                        );
                      }}
                    />
                    <button
                      className="icon-button"
                      aria-label={`Delete highlight ${highlight.text}`}
                      onClick={() => void deleteHighlight(highlight)}
                    >
                      <Trash2 size={15} />
                    </button>
                    {recoloring === highlight.id && (
                      <fieldset className="highlight-colors">
                        <legend className="sr-only">New color</legend>
                        {HIGHLIGHT_COLOR_NAMES.map((color) => (
                          <button
                            key={color}
                            className="highlight-color"
                            aria-label={`Make it ${color}`}
                            aria-pressed={
                              color === highlightColor(highlight.color)
                            }
                            style={{ background: HIGHLIGHT_COLORS[color] }}
                            onClick={() =>
                              void recolorHighlight(highlight, color)
                            }
                          />
                        ))}
                      </fieldset>
                    )}
                    {editingNote === highlight.id ? (
                      <form
                        className="highlight-note-editor"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void saveNote(highlight, noteDraft);
                        }}
                      >
                        <textarea
                          ref={(field) => {
                            if (field && document.activeElement !== field) {
                              field.focus();
                              field.scrollIntoView({ block: 'nearest' });
                            }
                          }}
                          aria-label={`Note for highlight ${highlight.text}`}
                          placeholder="Write a note about this passage"
                          maxLength={MAX_NOTE_LENGTH}
                          rows={4}
                          value={noteDraft}
                          onChange={(event) => setNoteDraft(event.target.value)}
                        />
                        <div>
                          <small>
                            {noteDraft.length}/{MAX_NOTE_LENGTH}
                          </small>
                          {highlight.note && (
                            <button
                              type="button"
                              className="text-button"
                              onClick={() => void saveNote(highlight, '')}
                            >
                              Delete note
                            </button>
                          )}
                          <button
                            type="button"
                            className="text-button"
                            onClick={() => setEditingNote(null)}
                          >
                            Cancel
                          </button>
                          <button type="submit" className="primary">
                            Save
                          </button>
                        </div>
                      </form>
                    ) : highlight.note ? (
                      <button
                        className="highlight-note"
                        aria-label={`Edit note: ${highlight.note}`}
                        onClick={() => startNote(highlight)}
                      >
                        <StickyNote size={14} />
                        <span>{highlight.note}</span>
                      </button>
                    ) : (
                      <button
                        className="highlight-add-note"
                        onClick={() => startNote(highlight)}
                      >
                        <Plus size={14} /> Add note
                      </button>
                    )}
                  </div>
                ))
              ) : (
                <p>
                  No highlights yet. Select words in an EPUB, then tap
                  Highlight.
                </p>
              )}
            </div>
          )}
          {panel === 'bookmarks' && (
            <div className="bookmark-list">
              {book.bookmarks.length ? (
                book.bookmarks.map((mark) => (
                  <div key={mark.id}>
                    <button onClick={() => void goTo(mark.location)}>
                      <BookmarkIcon size={17} />
                      <span>
                        {mark.label}
                        {mark.epubPage && (
                          <small>
                            {epubPageLabel(mark)}
                            {mark.epubPage.fontSize
                              ? ` · ${mark.epubPage.fontSize}px text`
                              : ''}
                          </small>
                        )}
                        <small>{mark.progress}% through</small>
                      </span>
                    </button>
                    <button
                      className="icon-button"
                      aria-label={`Delete bookmark ${mark.label}`}
                      onClick={async () => {
                        try {
                          callback.current(
                            await updateBook(book.id, {
                              bookmarks: book.bookmarks.filter(
                                (m) => m.id !== mark.id,
                              ),
                            }),
                          );
                        } catch (e) {
                          setError(errorMessage(e));
                        }
                      }}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))
              ) : (
                <p>
                  No bookmarks yet. Tap the bookmark icon while you read to save
                  a place.
                </p>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={picture !== null}
        onOpenChange={(open) => {
          if (!open) setPicture(null);
        }}
      >
        <DialogContent className="image-zoom-dialog">
          <DialogTitle>Illustration</DialogTitle>
          <DialogDescription>
            Pinch or use + to zoom. Drag to explore. Closing returns to the same
            page.
          </DialogDescription>
          {picture && (
            <ImagePage key={picture.src} src={picture.src} alt={picture.alt} />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
