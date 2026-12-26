import {
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
  memo,
  forwardRef,
} from 'react';
import { createPortal } from 'react-dom';
import style from './styles/InputPanel.module.scss';
import { useTranslation } from './i18n';

const MAX_AUTOCOMPLETE_DESC_LENGTH = 40;
const GADGET_HOVER_DELAY = 500;

export default function InputPanel({
  input,
  onInputChange,
  onSelectionInputChange,
  byteToInputMap,
  selectedInput,
  onClearSelection,
  showAutocomplete,
  setShowAutocomplete,
  gadgets,
  onCheckGadget,
  parsedInput,
}) {
  const [textareaRef, setTextareaRef] = useState(null);
  const [cursorPosition, setCursorPosition] = useState({ start: 0, end: 0 });
  const [suggestions, setSuggestions] = useState([]);
  const [selectedSuggestionIndex, setSelectedSuggestionIndex] = useState(0);
  const [autocompletePosition, setAutocompletePosition] = useState({
    top: 0,
    left: 0,
  });

  const highlightContentRef = useRef(null);
  const editorRef = useRef(null);
  const hoverTimerRef = useRef(null);
  const hoverSpanRef = useRef(null);
  const [gadgetTooltip, setGadgetTooltip] = useState(null);
  const t = useTranslation();

  const hideGadgetTooltip = useCallback(() => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    hoverSpanRef.current = null;
    setGadgetTooltip((prev) => (prev ? null : prev));
  }, []);

  useEffect(() => () => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
  }, []);

  useEffect(() => {
    if (showAutocomplete) hideGadgetTooltip();
  }, [showAutocomplete, hideGadgetTooltip]);

  const findByte = useCallback(
    (start, end) => {
      for (let i = 0; i < byteToInputMap.length; i++) {
        const row = byteToInputMap[i];
        if (!row) continue;

        for (let j = 0; j < row.length; j++) {
          const inputRange = row[j];
          if (!inputRange) continue;

          if (inputRange.start <= start && inputRange.end >= end) {
            return { rowIndex: i, byteIndex: j };
          }
        }
      }
    },
    [byteToInputMap]
  );

  // 处理输入框选择事件和光标移动事件
  const handleTextareaSelect = useCallback(
    (e) => {
      const start = e.target.selectionStart;
      const end = e.target.selectionEnd;

      setCursorPosition({ start, end });

      if (start === end) {
        // 光标移动到某个位置（没有选择文本）
        const found = findByte(start, start);
        onSelectionInputChange(found);
        return;
      }

      // 选择了文本
      const found = findByte(start, end - 1);
      onSelectionInputChange(found);
    },
    [findByte, onSelectionInputChange]
  );

  // 处理键盘事件，确保方向键移动也能触发高亮
  const handleKeyUp = useCallback(
    (e) => {
      onClearSelection();

      // 只处理方向键、Home、End等导航键
      const navKeys = [
        'ArrowLeft',
        'ArrowRight',
        'ArrowUp',
        'ArrowDown',
        'Home',
        'End',
        'PageUp',
        'PageDown',
      ];
      if (navKeys.includes(e.key)) {
        const pos = e.target.selectionStart;
        const found = findByte(pos, pos);
        onSelectionInputChange(found);
        setCursorPosition({ start: pos, end: pos });
      }
    },
    [findByte, onSelectionInputChange, onClearSelection]
  );

  const handleScroll = useCallback(
    (e) => {
      hideGadgetTooltip();
      if (highlightContentRef.current && textareaRef) {
        highlightContentRef.current.scrollTop = e.target.scrollTop;
        highlightContentRef.current.scrollLeft = e.target.scrollLeft;
      }

      // 更新autocomplete面板的位置
      if (showAutocomplete && autocompletePosition) {
        const cursorPos = textareaRef.selectionStart;
        const { top, left } = getCursorPosition(textareaRef, cursorPos);
        setAutocompletePosition({ top, left });
      }
    },
    [textareaRef, showAutocomplete, autocompletePosition, hideGadgetTooltip]
  );

  // 悬停在已解析的 gadget 调用上 0.5 秒后显示详情浮框
  const handleEditorPointerMove = useCallback(
    (e) => {
      const container = highlightContentRef.current;
      if (!container || showAutocomplete) {
        hideGadgetTooltip();
        return;
      }

      let hit = null;
      for (const span of container.querySelectorAll('[data-gadget-span]')) {
        const rect = span.getBoundingClientRect();
        if (
          e.clientX >= rect.left &&
          e.clientX <= rect.right &&
          e.clientY >= rect.top &&
          e.clientY <= rect.bottom
        ) {
          hit = { span, rect, name: span.dataset.gadgetSpan };
          break;
        }
      }

      if (!hit) {
        hideGadgetTooltip();
        return;
      }
      if (hoverSpanRef.current === hit.span) return;

      hideGadgetTooltip();
      hoverSpanRef.current = hit.span;
      const gadget = gadgets.find((g) => g.name === hit.name);
      if (!gadget) return;

      hoverTimerRef.current = setTimeout(() => {
        hoverTimerRef.current = null;
        setGadgetTooltip({
          gadget,
          anchorRect: hit.span.getBoundingClientRect(),
        });
      }, GADGET_HOVER_DELAY);
    },
    [gadgets, showAutocomplete, hideGadgetTooltip]
  );

  // 当十六进制字节被选中时，高亮输入框中对应的内容
  useEffect(() => {
    if (!selectedInput || !textareaRef) return;

    const { start, end } = selectedInput;
    textareaRef.focus();
    textareaRef.setSelectionRange(start, end);
    setCursorPosition({ start, end });

    // 确保光标位置可见
    requestAnimationFrame(() => {
      const { top } = getCursorPosition(textareaRef, end);
      const lineHeight =
        parseFloat(window.getComputedStyle(textareaRef).lineHeight) || 16;
      const buffer = lineHeight;
      if (top < 0) {
        textareaRef.scrollTop += top - buffer;
      } else if (top > textareaRef.clientHeight - lineHeight) {
        textareaRef.scrollTop += top - textareaRef.clientHeight + buffer;
      }
    });
  }, [selectedInput, textareaRef]);

  const handleAutocomplete = (text) => {
    const cursorPos = textareaRef.selectionStart;
    const beforeCursor = text.substring(0, cursorPos);
    const [, beforeComment] = beforeCursor.match(/^([^\/]*)(\/\/.*)?$/) || [
      ,
      beforeCursor,
    ];
    const match = beforeComment.match(/#([a-zA-Z0-9-]*)$/);

    if (match) {
      if (!gadgets.length) return;

      const query = match[1];
      const allow00 = !query.startsWith('-');

      const filteredSuggestions = gadgets
        .map((g) => {
          if (!allow00) {
            return { ...g, name: `-${g.name}` };
          }
          return g;
        })
        .filter((g) => g.name.toLowerCase().includes(query.toLowerCase()));

      setSuggestions(filteredSuggestions);
      setShowAutocomplete(filteredSuggestions.length > 0);
      setSelectedSuggestionIndex(0);

      const { top, left } = getCursorPosition(textareaRef, cursorPos);
      setAutocompletePosition({ top, left });
    } else {
      setShowAutocomplete(false);
    }
  };

  const getCursorPosition = (textarea, cursorPos) => {
    if (!textarea) return { top: 0, left: 0 };

    // 创建一个临时的div来模拟textarea
    const div = document.createElement('div');
    const style = window.getComputedStyle(textarea);
    [
      'width',
      'overflow',
      'fontFamily',
      'fontSize',
      'fontWeight',
      'fontStyle',
      'letterSpacing',
      'lineHeight',
      'padding',
      'whiteSpace',
      'wordWrap',
      'wordBreak',
    ].forEach((prop) => {
      div.style[prop] = style[prop];
    });
    div.style.position = 'absolute';
    div.style.visibility = 'hidden';

    const text = textarea.value.substring(0, cursorPos);
    div.textContent = text;

    // 创建一个span来标记光标位置
    const span = document.createElement('span');
    span.textContent = '|'; // 使用一个字符来模拟光标
    div.appendChild(span);

    document.body.appendChild(div);

    // 计算相对于textarea可视区域的坐标
    const top = span.offsetTop + span.offsetHeight - textarea.scrollTop;
    const left = span.offsetLeft - textarea.scrollLeft;

    document.body.removeChild(div);

    // 返回相对于textarea可视区域的坐标
    return { top, left };
  };

  const handleSuggestionSelect = (suggestion) => {
    const cursorPos = textareaRef.selectionStart;
    const textBeforeCursor = input.substring(0, cursorPos);
    const match = textBeforeCursor.match(/#([a-zA-Z0-9-]*)$/);

    if (match) {
      const startIndex = match.index;

      textareaRef.focus();
      textareaRef.setSelectionRange(startIndex, cursorPos);
      document.execCommand('insertText', false, `#${suggestion.name};`);

      setShowAutocomplete(false);
    }
  };

  const handleKeyDown = (e) => {
    hideGadgetTooltip();
    if (showAutocomplete) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedSuggestionIndex((prevIndex) =>
          Math.min(prevIndex + 1, suggestions.length - 1)
        );
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedSuggestionIndex((prevIndex) => Math.max(prevIndex - 1, 0));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (suggestions[selectedSuggestionIndex]) {
          handleSuggestionSelect(suggestions[selectedSuggestionIndex]);
        }
      } else if (e.key === 'Tab') {
        e.preventDefault();
        if (suggestions[selectedSuggestionIndex]) {
          handleSuggestionSelect(suggestions[selectedSuggestionIndex]);
        } else {
          handleTabKey();
        }
      } else if (e.key === 'Escape') {
        setShowAutocomplete(false);
      }
    } else if (e.key === 'Tab') {
      e.preventDefault();
      handleTabKey();
    }
  };

  const handleTabKey = () => {
    if (!textareaRef) return;

    const text = input || '';
    const cursorPos = textareaRef.selectionStart;

    const lineStart = text.lastIndexOf('\n', cursorPos - 1) + 1;

    const currentCol = cursorPos - lineStart;
    const beforeCurrent = text.substring(0, lineStart);
    const lines = beforeCurrent.split('\n');
    let targetCol = null;

    const LOOKBACK = 50;
    for (let i = lines.length - 2, tried = 0; i >= 0 && tried < LOOKBACK; i--, tried++) {
      const line = lines[i];
      const match = line.match(/\/\/.*$/);
      if (match) {
        const col = match.index;
        if (col > currentCol) {
          targetCol = col;
          break;
        }
      }
    }

    textareaRef.focus();
    if (targetCol != null) {
      const spaces = ' '.repeat(targetCol - currentCol);
      document.execCommand('insertText', false, spaces);
    } else {
      document.execCommand('insertText', false, '  ');
    }
  };

  return (
    <div className={style.inputPanel} ref={editorRef}>
      <div className={style.codeEditorContainer}>
        <HighlightContent ref={highlightContentRef} parsedInput={parsedInput} />
        <textarea
          ref={setTextareaRef}
          value={input}
          onChange={(e) => {
            hideGadgetTooltip();
            onInputChange(e.target.value);
            handleAutocomplete(e.target.value);
            setCursorPosition({
              start: e.target.selectionStart,
              end: e.target.selectionEnd,
            });
          }}
          onSelect={handleTextareaSelect}
          onKeyUp={handleKeyUp}
          onKeyDown={handleKeyDown}
          onScroll={handleScroll}
          onPointerMove={handleEditorPointerMove}
          onPointerLeave={hideGadgetTooltip}
          placeholder={t('input.placeholder')}
          className={style.codeInput}
          spellCheck="false"
        />
        {showAutocomplete && (
          <AutocompletePanel
            suggestions={suggestions}
            onSelect={handleSuggestionSelect}
            selectedIndex={selectedSuggestionIndex}
            style={autocompletePosition}
            onCheckGadget={onCheckGadget}
            setShowAutocomplete={setShowAutocomplete}
          />
        )}
      </div>

      {gadgetTooltip &&
        createPortal(
          <GadgetTooltip gadget={gadgetTooltip.gadget} anchorRect={gadgetTooltip.anchorRect} />,
          document.body
        )}
    </div>
  );
}

const HighlightLine = memo(
  ({ spans }) => {
    return (
      <div>
        {spans.length === 0 && <br />}
        {spans.map((span, spanIndex) => {
          const types = span.type ? span.type.split(',') : [];
          const className = types.map((t) => style[t]).join(' ');
          const isClosedGadget =
            types.includes('gadget') &&
            types.includes('closed') &&
            !types.includes('warning');
          const gadgetName = isClosedGadget
            ? span.content.slice(1, -1).replace(/^-/, '')
            : undefined;
          return (
            <span
              key={spanIndex}
              className={className}
              data-gadget-span={gadgetName}
            >
              {span.content}
            </span>
          );
        })}
      </div>
    );
  },
  (prevProps, nextProps) => {
    if (prevProps.spans === nextProps.spans) return true;
    if (prevProps.spans.length !== nextProps.spans.length) return false;
    for (let i = 0; i < prevProps.spans.length; i++) {
      if (
        prevProps.spans[i].type !== nextProps.spans[i].type ||
        prevProps.spans[i].content !== nextProps.spans[i].content
      ) {
        return false;
      }
    }
    return true;
  }
);

const HighlightContent = memo(
  forwardRef(({ parsedInput }, ref) => {
    const { highlightLines } = parsedInput;

    return (
      <div className={style.highlightContent} ref={ref}>
        {highlightLines.map((spans, index) => (
          <HighlightLine key={index} spans={spans} />
        ))}
      </div>
    );
  })
);

function AutocompletePanel({
  suggestions,
  onSelect,
  selectedIndex,
  style: positionStyle,
  onCheckGadget,
  setShowAutocomplete,
}) {
  const panelRef = useRef(null);

  useEffect(() => {
    if (panelRef.current && selectedIndex !== null) {
      const selectedItem = panelRef.current.children[selectedIndex];
      if (selectedItem) {
        selectedItem.scrollIntoView({ block: 'center' });
      }
    }
  }, [selectedIndex]);

  if (!suggestions.length) {
    return null;
  }

  return (
    <div
      className={style.autocompletePanel}
      style={positionStyle}
      ref={panelRef}
    >
      {suggestions.map((suggestion, index) => {
        const firstLine = suggestion.desc?.split('\n')[0] || '';
        const desc =
          firstLine.length > MAX_AUTOCOMPLETE_DESC_LENGTH
            ? `${firstLine.slice(0, MAX_AUTOCOMPLETE_DESC_LENGTH)}…`
            : firstLine;

        return (
          <div
            key={suggestion.name}
            className={`${style.suggestionItem} ${
              index === selectedIndex ? style.selected : ''
            }`}
            onClick={() => onSelect(suggestion)}
          >
            <span className={style.name}>{suggestion.name}</span>
            <span className={style.addr}>{suggestion.addr}</span>
            {suggestion.tags.map((tag) => (
              <span key={tag.name} className={`${style.tag} ${style[tag.color]}`}>
                {tag.name}
              </span>
            ))}
            <span className={style.desc}>{desc}</span>
            <button
              className={style.arrowButton}
              onClick={(e) => {
                e.stopPropagation();
                setShowAutocomplete(false);
                onCheckGadget(suggestion);
              }}
            >
              →
            </button>
          </div>
        );
      })}
    </div>
  );
}

function GadgetTooltip({ gadget, anchorRect }) {
  const tooltipRef = useRef(null);
  const [position, setPosition] = useState(null);

  useLayoutEffect(() => {
    const el = tooltipRef.current;
    if (!el) return;

    const { width, height } = el.getBoundingClientRect();
    const margin = 8;
    const left = Math.max(
      margin,
      Math.min(
        anchorRect.left + anchorRect.width / 2 - width / 2,
        window.innerWidth - width - margin
      )
    );
    let top = anchorRect.bottom + 6;
    if (top + height > window.innerHeight - margin) {
      top = Math.max(margin, anchorRect.top - height - 6);
    }
    setPosition({ top, left });
  }, [anchorRect]);

  return (
    <div
      ref={tooltipRef}
      className={style.gadgetTooltip}
      style={position ? { top: position.top, left: position.left } : { visibility: 'hidden' }}
    >
      <div className={style.tooltipHeader}>
        <span className={style.tooltipName}>#{gadget.name}</span>
        <span className={style.tooltipAddr}>{gadget.addr}</span>
      </div>
      {gadget.tags?.length > 0 && (
        <div className={style.tooltipTags}>
          {gadget.tags.map((tag, index) => (
            <span key={index} className={`${style.tag} ${style[tag.color] || style.gray}`}>
              {tag.name}
            </span>
          ))}
        </div>
      )}
      {gadget.desc && <div className={style.tooltipDesc}>{gadget.desc}</div>}
    </div>
  );
}
