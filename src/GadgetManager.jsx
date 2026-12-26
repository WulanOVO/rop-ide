import {
  useState,
  useCallback,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
} from 'react';
import { createPortal } from 'react-dom';
import Svg from './svg';
import style from './styles/GadgetManager.module.scss';
import { useTranslation } from './i18n';

const MENU_WIDTH = 136;
const MENU_HEIGHT = 112;
const DRAG_THRESHOLD = 5;
const EDGE_ZONE = 80;
const MIN_SCROLL_SPEED = 0.4;
const MAX_SCROLL_SPEED = 12;
const ACCEL_TAU = 130;
const BRAKE_TAU = 50;

export default function GadgetManager({
  gadgets,
  onUpdateGadgets,
  onClose,
  highlightedGadget,
  setHighlightedGadget,
}) {
  const t = useTranslation();
  const [localGadgets, setLocalGadgets] = useState(gadgets);
  const [editingIndex, setEditingIndex] = useState(null);
  const [editingGadget, setEditingGadget] = useState(null);
  const [newTag, setNewTag] = useState({ name: '', color: 'gray' });
  const [searchTerm, setSearchTerm] = useState('');
  const [menu, setMenu] = useState(null);
  const [dragIndex, setDragIndex] = useState(null);
  const [previewIndex, setPreviewIndex] = useState(null);

  const gadgetListRef = useRef(null);
  const highlightedGadgetRef = useRef(null);
  const menuRef = useRef(null);
  const dragStartedRef = useRef(false);
  const gestureRef = useRef(null);
  const pointerHandlersRef = useRef(null);
  const dragIndexRef = useRef(null);
  const previewIndexRef = useRef(null);
  const pointerYRef = useRef(0);
  const edgeSpeedRef = useRef(0);
  const smoothedSpeedRef = useRef(0);
  const autoScrollFrameRef = useRef(null);
  const lastFrameTimeRef = useRef(0);

  const closeMenu = useCallback(() => setMenu(null), []);

  useEffect(() => {
    if (!menu) return;

    const handleOutsideClick = (e) => {
      if (menuRef.current?.contains(e.target)) return;
      if (e.target.closest?.('[data-gadget-menu-trigger]')) return;
      closeMenu();
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') closeMenu();
    };

    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menu, closeMenu]);

  // 滚动到高亮gadget
  const scrollToHighlightedGadget = useCallback(() => {
    if (gadgetListRef.current && highlightedGadgetRef.current) {
      highlightedGadgetRef.current.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }
  }, []);

  useEffect(() => {
    if (highlightedGadget && gadgetListRef.current) {
      const timer = setTimeout(scrollToHighlightedGadget, 100);
      return () => clearTimeout(timer);
    }
  }, [highlightedGadget, scrollToHighlightedGadget]);

  const filteredGadgets = useMemo(() => {
    if (!searchTerm) return localGadgets;

    return localGadgets.filter(
      (gadget) =>
        gadget.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
        gadget.addr.toLowerCase().includes(searchTerm.toLowerCase()) ||
        gadget.desc.toLowerCase().includes(searchTerm.toLowerCase()) ||
        gadget.tags.some((tag) =>
          tag.name.toLowerCase().includes(searchTerm.toLowerCase())
        )
    );
  }, [localGadgets, searchTerm]);

  const findOriginalIndex = useCallback(
    (filteredIndex) => {
      if (!searchTerm) return filteredIndex;
      const filteredItem = filteredGadgets[filteredIndex];
      return localGadgets.findIndex((g) => g === filteredItem);
    },
    [filteredGadgets, localGadgets, searchTerm]
  );

  const handleCancelEdit = useCallback(() => {
    setLocalGadgets(gadgets);
    setEditingIndex(null);
    setEditingGadget(null);
    setHighlightedGadget(null);
  }, [setHighlightedGadget, gadgets]);

  const handleToggleMenu = useCallback(
    (e, index) => {
      if (dragStartedRef.current) {
        dragStartedRef.current = false;
        return;
      }

      const rect = e.currentTarget.getBoundingClientRect();
      const left = Math.max(
        8,
        Math.min(rect.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8)
      );
      let top = rect.bottom + 4;
      if (top + MENU_HEIGHT > window.innerHeight - 8) {
        top = Math.max(8, rect.top - MENU_HEIGHT - 4);
      }

      setMenu((prev) => (prev?.index === index ? null : { index, top, left }));
    },
    []
  );

  // 按稳定的文档几何计算插入位置，不受 CSS order 重排影响
  const computePreviewIndex = useCallback((container, clientY, fromIndex) => {
    const table = container.querySelector('[data-gadget-table]');
    const rows = [...container.querySelectorAll('[data-gadget-row]')];
    if (!table || rows.length <= 1) return 0;

    const header = table.querySelector('[data-gadget-table-header]');
    const firstRowTopDoc =
      table.getBoundingClientRect().top +
      container.scrollTop +
      (header ? header.offsetHeight : 0);
    let remaining = clientY + container.scrollTop - firstRowTopDoc;
    let insert = 0;

    for (const row of rows) {
      if (Number(row.dataset.index) === fromIndex) continue;
      const height = row.offsetHeight;
      if (remaining < height / 2) return insert;
      remaining -= height;
      insert += 1;
    }
    return insert;
  }, []);

  const setPreview = useCallback((next) => {
    if (previewIndexRef.current === next) return;
    previewIndexRef.current = next;
    setPreviewIndex(next);
  }, []);

  const updatePreview = useCallback(
    (clientY) => {
      const container = gadgetListRef.current;
      const fromIndex = dragIndexRef.current;
      if (!container || fromIndex === null) return;

      setPreview(computePreviewIndex(container, clientY, fromIndex));
    },
    [computePreviewIndex, setPreview]
  );

  // 边缘速度按进入深度平缓增长并限幅
  const computeEdgeSpeed = useCallback((clientY) => {
    const container = gadgetListRef.current;
    if (!container) return 0;

    const rect = container.getBoundingClientRect();
    const maxScroll = container.scrollHeight - container.clientHeight;
    const topDist = clientY - rect.top;
    const bottomDist = rect.bottom - clientY;
    const speedAt = (dist) => {
      const ratio = Math.min(1, Math.max(0, 1 - Math.max(0, dist) / EDGE_ZONE));
      return MIN_SCROLL_SPEED + ratio * ratio * (MAX_SCROLL_SPEED - MIN_SCROLL_SPEED);
    };

    let target = 0;
    if (topDist < EDGE_ZONE && container.scrollTop > 0) {
      target = -speedAt(topDist);
    } else if (bottomDist < EDGE_ZONE && container.scrollTop < maxScroll) {
      target = speedAt(bottomDist);
    }

    return target;
  }, []);

  const runAutoScroll = useCallback(
    (time) => {
      if (gestureRef.current?.active !== true) {
        autoScrollFrameRef.current = null;
        return;
      }

      const container = gadgetListRef.current;
      const dt = lastFrameTimeRef.current
        ? Math.min(time - lastFrameTimeRef.current, 32)
        : 16.67;
      lastFrameTimeRef.current = time;

      const target = edgeSpeedRef.current;
      const current = smoothedSpeedRef.current;
      if (
        target !== 0 &&
        current !== 0 &&
        Math.sign(target) !== Math.sign(current)
      ) {
        // 反向时先平稳刹停，再从 0 缓慢起步
        smoothedSpeedRef.current = current * Math.exp(-dt / BRAKE_TAU);
        if (Math.abs(smoothedSpeedRef.current) < 0.12) {
          smoothedSpeedRef.current = 0;
        }
      } else {
        smoothedSpeedRef.current =
          current + (target - current) * (1 - Math.exp(-dt / ACCEL_TAU));
        if (Math.abs(smoothedSpeedRef.current) < 0.04) {
          smoothedSpeedRef.current = 0;
        }
      }

      if (container) {
        const maxScroll = container.scrollHeight - container.clientHeight;
        if (
          (smoothedSpeedRef.current < 0 && container.scrollTop <= 0) ||
          (smoothedSpeedRef.current > 0 && container.scrollTop >= maxScroll)
        ) {
          smoothedSpeedRef.current = 0;
          edgeSpeedRef.current = 0;
        } else if (smoothedSpeedRef.current !== 0) {
          const before = container.scrollTop;
          container.scrollTop = Math.max(
            0,
            Math.min(
              before + (smoothedSpeedRef.current * dt) / 16.67,
              maxScroll
            )
          );
          if (container.scrollTop !== before) {
            updatePreview(pointerYRef.current);
          }
        }
      }

      autoScrollFrameRef.current = requestAnimationFrame(runAutoScroll);
    },
    [updatePreview]
  );

  const commitDrag = useCallback(() => {
    const fromIndex = dragIndexRef.current;
    const insertIndex = previewIndexRef.current;
    if (fromIndex === null || insertIndex === null || insertIndex === fromIndex) {
      return;
    }

    const newGadgets = [...localGadgets];
    const [draggedItem] = newGadgets.splice(fromIndex, 1);
    newGadgets.splice(insertIndex, 0, draggedItem);
    setLocalGadgets(newGadgets);
    onUpdateGadgets(newGadgets);
  }, [localGadgets, onUpdateGadgets]);

  const resetDrag = useCallback(() => {
    gestureRef.current = null;
    if (pointerHandlersRef.current) {
      const { move, up, cancel } = pointerHandlersRef.current;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      pointerHandlersRef.current = null;
    }
    dragIndexRef.current = null;
    previewIndexRef.current = null;
    edgeSpeedRef.current = 0;
    smoothedSpeedRef.current = 0;
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    if (autoScrollFrameRef.current !== null) {
      cancelAnimationFrame(autoScrollFrameRef.current);
      autoScrollFrameRef.current = null;
    }
    setDragIndex(null);
    setPreviewIndex(null);
    setTimeout(() => {
      dragStartedRef.current = false;
    }, 0);
  }, []);

  useEffect(
    () => () => {
      if (pointerHandlersRef.current) {
        const { move, up, cancel } = pointerHandlersRef.current;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', cancel);
      }
      if (autoScrollFrameRef.current !== null) {
        cancelAnimationFrame(autoScrollFrameRef.current);
      }
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    },
    []
  );

  const activateDrag = useCallback(
    (index, clientY) => {
      dragStartedRef.current = true;
      dragIndexRef.current = index;
      setPreview(index);
      setDragIndex(index);
      closeMenu();
      pointerYRef.current = clientY;
      edgeSpeedRef.current = 0;
      smoothedSpeedRef.current = 0;
      lastFrameTimeRef.current = 0;
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'grabbing';
      autoScrollFrameRef.current = requestAnimationFrame(runAutoScroll);
    },
    [closeMenu, runAutoScroll, setPreview]
  );

  const handleHandlePointerDown = useCallback(
    (e, index) => {
      if (e.button !== 0 || editingIndex !== null || searchTerm) return;

      gestureRef.current = {
        pointerId: e.pointerId,
        index,
        startX: e.clientX,
        startY: e.clientY,
        active: false,
      };
      pointerYRef.current = e.clientY;

      const move = (moveEvent) => {
        const gesture = gestureRef.current;
        if (!gesture || moveEvent.pointerId !== gesture.pointerId) return;

        pointerYRef.current = moveEvent.clientY;
        if (!gesture.active) {
          const distance = Math.hypot(
            moveEvent.clientX - gesture.startX,
            moveEvent.clientY - gesture.startY
          );
          if (distance < DRAG_THRESHOLD) return;
          gesture.active = true;
          activateDrag(gesture.index, moveEvent.clientY);
        }

        edgeSpeedRef.current = computeEdgeSpeed(moveEvent.clientY);
        updatePreview(moveEvent.clientY);
      };

      const up = (upEvent) => {
        const gesture = gestureRef.current;
        if (!gesture || upEvent.pointerId !== gesture.pointerId) return;
        if (gesture.active) commitDrag();
        resetDrag();
      };

      const cancel = () => resetDrag();

      pointerHandlersRef.current = { move, up, cancel };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', cancel);
    },
    [editingIndex, searchTerm, activateDrag, computeEdgeSpeed, updatePreview, commitDrag, resetDrag]
  );

  const handleListScroll = useCallback(() => {
    closeMenu();
    if (gestureRef.current?.active) {
      updatePreview(pointerYRef.current);
    }
  }, [closeMenu, updatePreview]);

  const handleStartEdit = useCallback(
    (index) => {
      closeMenu();
      setEditingIndex(index);
      setEditingGadget(localGadgets[index]);
      setHighlightedGadget(localGadgets[index]);
    },
    [closeMenu, localGadgets, setHighlightedGadget]
  );

  const handleDeleteGadget = useCallback(
    (index) => {
      closeMenu();
      if (!window.confirm(t('gadget.confirmDelete'))) return;

      if (editingIndex === index) {
        handleCancelEdit();
        return;
      }

      const updatedGadgets = localGadgets.filter((_, i) => i !== index);
      setLocalGadgets(updatedGadgets);
      onUpdateGadgets(updatedGadgets);

      if (editingIndex !== null && editingIndex > index) {
        setEditingIndex(editingIndex - 1);
      }
    },
    [closeMenu, localGadgets, onUpdateGadgets, editingIndex, handleCancelEdit, t]
  );

  const handleAddGadget = useCallback(() => {
    closeMenu();
    let currentGadgets = localGadgets;
    if (editingIndex !== null && editingIndex === localGadgets.length - 1) {
      currentGadgets = localGadgets.slice(0, -1);
    }

    const newGadget = {
      name: '',
      addr: '',
      desc: '',
      tags: [],
    };

    const updatedGadgets = [...currentGadgets, newGadget];
    setLocalGadgets(updatedGadgets);
    setEditingIndex(updatedGadgets.length - 1);
    setEditingGadget(newGadget);
    setHighlightedGadget(newGadget);
  }, [closeMenu, localGadgets, setHighlightedGadget, editingIndex]);

  const handleSaveGadget = useCallback(() => {
    if (editingIndex === null || !editingGadget) return;

    if (editingGadget.name.trim() === '') {
      alert(t('gadget.nameRequired'));
      return;
    } else if (editingGadget.addr.trim() === '') {
      alert(t('gadget.addrRequired'));
      return;
    }

    let formattedAddr = editingGadget.addr.toUpperCase();
    while (formattedAddr.length < 5) {
      formattedAddr = '0' + formattedAddr;
    }

    const gadgetToSave = {
      ...editingGadget,
      addr: formattedAddr,
    };

    const updatedLocalGadgets = [...localGadgets];
    updatedLocalGadgets[editingIndex] = gadgetToSave;
    setLocalGadgets(updatedLocalGadgets);
    onUpdateGadgets(updatedLocalGadgets);

    setEditingIndex(null);
    setEditingGadget(null);
    setHighlightedGadget(null);
  }, [localGadgets, editingGadget, editingIndex, onUpdateGadgets, setHighlightedGadget, t]);

  const handleGadgetChange = useCallback((field, value) => {
    setEditingGadget((prev) => ({
      ...prev,
      [field]: value,
    }));
  }, []);

  const handleTagChange = useCallback((field, value) => {
    setNewTag((prev) => ({
      ...prev,
      [field]: value,
    }));
  }, []);

  const handleAddTag = useCallback(() => {
    if (newTag.name.trim() !== '') {
      const updatedTags = [...editingGadget.tags, { ...newTag }];
      setEditingGadget((prev) => ({
        ...prev,
        tags: updatedTags,
      }));
      setNewTag({ name: '', color: 'gray' });
    }
  }, [editingGadget, newTag]);

  const handleRemoveTag = useCallback(
    (tagIndex) => {
      const updatedTags = editingGadget.tags.filter((_, i) => i !== tagIndex);
      setEditingGadget((prev) => ({
        ...prev,
        tags: updatedTags,
      }));
    },
    [editingGadget]
  );

  const handleExportGadgets = useCallback(() => {
    const dataStr = JSON.stringify(localGadgets);
    const dataUri =
      'data:application/json;charset=utf-8,' + encodeURIComponent(dataStr);
    const linkElement = document.createElement('a');
    linkElement.setAttribute('href', dataUri);
    linkElement.setAttribute('download', 'gadgets.json');
    linkElement.click();
  }, [localGadgets]);

  return (
    <div className={style.overlay}>
      <div className={style.managerPanel}>
        <div className={style.header}>
          <h2>{t('gadget.title')}</h2>
          <div className={style.panelActions}>
            <div className={style.searchContainer}>
              <input
                type="text"
                placeholder={t('gadget.search')}
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className={style.searchInput}
              />
            </div>
            <button
              onClick={handleExportGadgets}
              className={style.exportButton}
            >
              {t('gadget.export')}
            </button>
            <button onClick={handleAddGadget} className={style.addButton}>
              <Svg size={16} icon="add" />
              {t('gadget.add')}
            </button>
            <button
              onClick={onClose}
              className={style.closeButton}
              title={t('gadget.close')}
              aria-label={t('gadget.close')}
            >
              <Svg size={18} icon="close" />
            </button>
          </div>
        </div>

        <div
          ref={gadgetListRef}
          className={style.gadgetList}
          onScroll={handleListScroll}
        >
          <div className={style.table} data-gadget-table>
            <div className={style.tableHeader} data-gadget-table-header>
              <div>{t('gadget.colName')}</div>
              <div>{t('gadget.colAddress')}</div>
              <div>{t('gadget.colDesc')}</div>
              <div />
            </div>

            {filteredGadgets.map((gadget, filteredIndex) => {
              const originalIndex = findOriginalIndex(filteredIndex);
              const isHighlighted = !!(
                highlightedGadget && highlightedGadget.name === gadget.name
              );
              const isEditing = editingIndex === originalIndex;
              const rowRef = isHighlighted ? highlightedGadgetRef : null;
              const rowKey = `${gadget.name}-${originalIndex}`;
              const draggable = editingIndex === null && !searchTerm;

              if (isEditing && editingGadget) {
                return (
                  <GadgetEditRow
                    key={rowKey}
                    ref={rowRef}
                    editingGadget={editingGadget}
                    isHighlighted={isHighlighted}
                    newTag={newTag}
                    onSave={handleSaveGadget}
                    onCancel={handleCancelEdit}
                    onChange={handleGadgetChange}
                    onTagChange={handleTagChange}
                    onAddTag={handleAddTag}
                    onRemoveTag={handleRemoveTag}
                  />
                );
              }

              let order;
              if (dragIndex !== null && previewIndex !== null) {
                if (originalIndex === dragIndex) {
                  order = previewIndex;
                } else {
                  const pos = originalIndex < dragIndex ? originalIndex : originalIndex - 1;
                  order = pos >= previewIndex ? pos + 1 : pos;
                }
              }

              return (
                <GadgetRow
                  key={rowKey}
                  ref={rowRef}
                  gadget={gadget}
                  index={originalIndex}
                  order={order}
                  isHighlighted={isHighlighted}
                  isPlaceholder={dragIndex === originalIndex}
                  menuOpen={menu?.index === originalIndex}
                  draggable={draggable}
                  onToggleMenu={handleToggleMenu}
                  onHandlePointerDown={handleHandlePointerDown}
                />
              );
            })}
          </div>
        </div>
      </div>

      {menu &&
        createPortal(
          <div
            ref={menuRef}
            className={style.rowMenu}
            style={{ top: menu.top, left: menu.left }}
            role="menu"
          >
            <div className={style.menuHint}>{t('gadget.menuHint')}</div>
            <button
              type="button"
              role="menuitem"
              className={style.menuItem}
              onClick={() => handleStartEdit(menu.index)}
            >
              <Svg size={14} icon="edit" />
              {t('gadget.edit')}
            </button>
            <button
              type="button"
              role="menuitem"
              className={`${style.menuItem} ${style.dangerMenuItem}`}
              onClick={() => handleDeleteGadget(menu.index)}
            >
              <Svg size={14} icon="delete" />
              {t('gadget.delete')}
            </button>
          </div>,
          document.body
        )}
    </div>
  );
}

function GadgetRow({
  ref,
  gadget,
  index,
  order,
  isHighlighted,
  isPlaceholder,
  menuOpen,
  draggable,
  onToggleMenu,
  onHandlePointerDown,
}) {
  const t = useTranslation();
  const rowClass = [
    style.tableRow,
    isHighlighted ? style.highlighted : '',
    isPlaceholder ? style.dragPlaceholder : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={ref}
      data-gadget-row
      data-index={index}
      className={rowClass}
      style={order !== undefined ? { order } : undefined}
    >
      <div className={style.nameCell}>{gadget.name}</div>
      <div className={style.addrCell}>{gadget.addr}</div>
      <div className={style.descCell}>
        {gadget.tags?.length > 0 && (
          <span className={style.rowTags}>
            {gadget.tags.map((tag, tagIndex) => (
              <span
                key={tagIndex}
                className={`${style.tag} ${style[tag.color] || style.gray}`}
              >
                {tag.name}
              </span>
            ))}
          </span>
        )}
        <span>{gadget.desc}</span>
      </div>
      <div className={style.actionCell}>
        <button
          type="button"
          data-gadget-menu-trigger
          onPointerDown={draggable ? (e) => onHandlePointerDown(e, index) : undefined}
          onClick={(e) => onToggleMenu(e, index)}
          className={`${style.moreButton} ${menuOpen ? style.moreButtonActive : ''} ${
            draggable ? style.dragHandle : ''
          }`}
          title={t('gadget.dragHint')}
          aria-label={t('gadget.more')}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
        >
          <Svg size={18} icon="more" />
        </button>
      </div>
    </div>
  );
}

function GadgetEditRow({
  ref,
  editingGadget,
  isHighlighted,
  newTag,
  onSave,
  onCancel,
  onChange,
  onTagChange,
  onAddTag,
  onRemoveTag,
}) {
  const t = useTranslation();
  const descRef = useRef(null);

  // 按描述实际内容行数确定初始高度，仍保留手动拖拽调整
  useLayoutEffect(() => {
    const el = descRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.offsetHeight, 54), 300)}px`;
  }, []);

  return (
    <div
      ref={ref}
      tabIndex="-1"
      className={`${style.tableRow} ${style.editRow} ${
        isHighlighted ? style.highlighted : ''
      }`}
    >
      <div className={style.nameCell}>
        <input
          type="text"
          value={editingGadget.name}
          onChange={(e) => {
            if (!/\s/.test(e.target.value)) {
              onChange('name', e.target.value);
            }
          }}
          className={`${style.inlineInput} ${style.nameInput}`}
          placeholder={t('gadget.name')}
        />
      </div>

      <div className={style.addrCell}>
        <input
          type="text"
          value={editingGadget.addr}
          onChange={(e) => {
            const value = e.target.value;
            if (/^[0-9A-Fa-f]*$/.test(value) && value.length <= 5) {
              onChange('addr', value);
            }
          }}
          className={`${style.inlineInput} ${style.addrInput}`}
          placeholder={t('gadget.addressPlaceholder')}
        />
      </div>

      <div className={style.descCell}>
        <textarea
          ref={descRef}
          value={editingGadget.desc}
          onChange={(e) => onChange('desc', e.target.value)}
          className={style.inlineTextarea}
          rows="2"
          placeholder={t('gadget.descPlaceholder')}
        />

        <div className={style.tagManager}>
          <div className={style.tagManagerLabel}>{t('gadget.tags')}</div>

          <div className={style.tagsContainer}>
            {editingGadget.tags?.map((tag, tagIndex) => (
              <span
                key={tagIndex}
                className={`${style.tag} ${style[tag.color] || style.gray}`}
              >
                {tag.name}
                <button
                  type="button"
                  onClick={() => onRemoveTag(tagIndex)}
                  className={style.removeTagButton}
                  title={t('gadget.removeTag')}
                >
                  <Svg size={12} icon="close" />
                </button>
              </span>
            ))}
          </div>

          <div className={style.addTagForm}>
            <input
              type="text"
              placeholder={t('gadget.tagName')}
              value={newTag.name}
              onChange={(e) => onTagChange('name', e.target.value)}
              className={style.tagInput}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onAddTag();
                }
              }}
            />
            <select
              value={newTag.color}
              onChange={(e) => onTagChange('color', e.target.value)}
              className={style.tagSelect}
            >
              <option value="gray">{t('gadget.gray')}</option>
              <option value="blue">{t('gadget.blue')}</option>
              <option value="yellow">{t('gadget.yellow')}</option>
              <option value="orange">{t('gadget.orange')}</option>
              <option value="green">{t('gadget.green')}</option>
              <option value="purple">{t('gadget.purple')}</option>
            </select>
            <button type="button" onClick={onAddTag} className={style.addTagButton}>
              <Svg size={14} icon="add" />
              {t('gadget.addTag')}
            </button>
          </div>
        </div>
      </div>

      <div className={`${style.actionCell} ${style.editActions}`}>
        <button
          type="button"
          onClick={onSave}
          className={style.saveButton}
          title={t('admin.save')}
        >
          <Svg size={16} icon="ok" />
        </button>
        <button
          type="button"
          onClick={onCancel}
          className={style.cancelButton}
          title={t('admin.cancel')}
        >
          <Svg size={16} icon="close" />
        </button>
      </div>
    </div>
  );
}
