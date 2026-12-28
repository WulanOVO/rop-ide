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

const getGroupKey = (gadget) => {
  const name = typeof gadget.group === 'string' ? gadget.group.trim() : '';
  return name || null;
};

const hasDuplicateName = (gadgets, index, name) =>
  gadgets.some(
    (gadget, i) => i !== index && (gadget.name || '').trim() === name
  );

const reorderByGroup = (list) => {
  const groups = [];
  const groupMap = new Map();
  const ungrouped = [];

  for (const gadget of list) {
    const key = getGroupKey(gadget);
    if (key === null) {
      ungrouped.push(gadget);
      continue;
    }
    let bucket = groupMap.get(key);
    if (!bucket) {
      bucket = { key, items: [] };
      groupMap.set(key, bucket);
      groups.push(bucket);
    }
    bucket.items.push(gadget);
  }

  return [...groups.flatMap((bucket) => bucket.items), ...ungrouped];
};

export default function GadgetManager({
  gadgets,
  isNarrowScreen = false,
  onUpdateGadgets,
  onClose,
  highlightedGadget,
  setHighlightedGadget,
}) {
  const t = useTranslation();
  const [localGadgets, setLocalGadgets] = useState(() => reorderByGroup(gadgets));
  const [editingIndex, setEditingIndex] = useState(null);
  const [editingGadget, setEditingGadget] = useState(null);
  const [newTag, setNewTag] = useState({ name: '', color: 'gray' });
  const [searchTerm, setSearchTerm] = useState('');
  const [menu, setMenu] = useState(null);
  const [drag, setDrag] = useState(null);
  const [preview, setPreviewState] = useState(null);
  const [renamingGroup, setRenamingGroup] = useState(null);

  const gadgetListRef = useRef(null);
  const highlightedGadgetRef = useRef(null);
  const menuRef = useRef(null);
  const dragStartedRef = useRef(false);
  const gestureRef = useRef(null);
  const pointerHandlersRef = useRef(null);
  const dragRef = useRef(null);
  const previewRef = useRef(null);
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

  const hasGroups = useMemo(
    () => localGadgets.some((gadget) => getGroupKey(gadget) !== null),
    [localGadgets]
  );

  const existingGroups = useMemo(() => {
    const names = [];
    for (const gadget of localGadgets) {
      const key = getGroupKey(gadget);
      if (key !== null && !names.includes(key)) names.push(key);
    }
    return names;
  }, [localGadgets]);

  const isDuplicateName = useMemo(() => {
    if (editingIndex === null || !editingGadget) return false;
    const name = editingGadget.name.trim();
    return name !== '' && hasDuplicateName(localGadgets, editingIndex, name);
  }, [editingIndex, editingGadget, localGadgets]);

  const groupedSections = useMemo(() => {
    const sections = [];
    const byKey = new Map();
    for (const gadget of filteredGadgets) {
      const key = hasGroups ? getGroupKey(gadget) : null;
      let section = byKey.get(key);
      if (!section) {
        section = { key, items: [] };
        byKey.set(key, section);
        sections.push(section);
      }
      section.items.push({ gadget, originalIndex: localGadgets.indexOf(gadget) });
    }
    const otherIndex = sections.findIndex((s) => s.key === null);
    if (otherIndex !== -1) sections.push(sections.splice(otherIndex, 1)[0]);
    return sections;
  }, [filteredGadgets, hasGroups, localGadgets]);

  // 拖动 gadget：在目标分组内插入灰色占位行；拖动分组：整体占位块吸附到目标分组顺序位置
  const displaySections = useMemo(() => {
    if (!drag) return groupedSections;

    if (drag.type === 'group') {
      const draggedSection = groupedSections.find((s) => s.key === drag.key);
      if (!draggedSection) return groupedSections;

      const groups = groupedSections.filter(
        (s) => s.key !== null && s.key !== drag.key
      );
      const other = groupedSections.find((s) => s.key === null);
      const at = Math.min(preview?.groupIndex ?? 0, groups.length);
      groups.splice(at, 0, { ...draggedSection, placeholder: true });
      return other ? [...groups, other] : groups;
    }

    const sections = groupedSections
      .map((section) => ({
        ...section,
        items: section.items.filter(
          ({ originalIndex }) => originalIndex !== drag.index
        ),
      }))
      .filter((section) => section.items.length > 0);

    if (preview && preview.groupKey !== undefined) {
      const targetSection = sections.find(
        (section) => section.key === preview.groupKey
      );
      if (targetSection) {
        targetSection.items.splice(
          Math.min(preview.localIndex, targetSection.items.length),
          0,
          {
            placeholder: true,
            originalIndex: drag.index,
            gadget: localGadgets[drag.index],
          }
        );
      }
    }
    return sections;
  }, [groupedSections, drag, preview, localGadgets]);

  const handleCancelEdit = useCallback(() => {
    setLocalGadgets(reorderByGroup(gadgets));
    setEditingIndex(null);
    setEditingGadget(null);
    setHighlightedGadget(null);
  }, [setHighlightedGadget, gadgets]);

  const handleToggleMenu = useCallback(
    (e, target) => {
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

      setMenu((prev) => {
        const same =
          prev &&
          prev.type === target.type &&
          (target.type === 'group'
            ? prev.key === target.key
            : prev.index === target.index);
        return same ? null : { ...target, top, left };
      });
    },
    []
  );

  // 用「去掉占位块后」的稳定几何计算插入点：补偿占位块高度避免反馈震荡，
  // 跨组交界处按 2px 分隔线切分，使任意分组（含末尾）都可作为落点
  const computePreviewTarget = useCallback((container, clientY, fromIndex) => {
    const rows = [...container.querySelectorAll('[data-gadget-row]')];
    const draggedRow = rows.find((row) => Number(row.dataset.index) === fromIndex);
    if (!draggedRow) return null;

    const placeholderHeight = draggedRow.offsetHeight;
    const others = [];
    let passedPlaceholder = false;
    for (const row of rows) {
      if (row === draggedRow) {
        passedPlaceholder = true;
        continue;
      }
      const rect = row.getBoundingClientRect();
      const shift = passedPlaceholder ? placeholderHeight : 0;
      const height = row.offsetHeight;
      const top = rect.top - shift;
      others.push({
        groupKey: row.dataset.group || null,
        top,
        bottom: top + height,
        middle: top + height / 2,
      });
    }

    if (others.length === 0) {
      return { groupKey: getGroupKey(localGadgets[fromIndex]), localIndex: 0 };
    }

    let slot = 0;
    while (slot < others.length && clientY >= others[slot].middle) slot += 1;

    let groupKey;
    let localIndex = 0;
    if (
      slot > 0 &&
      slot < others.length &&
      others[slot - 1].groupKey !== others[slot].groupKey &&
      clientY < others[slot - 1].bottom + 2
    ) {
      // 分隔线以上归入上一组末尾，避免跨组时只能落到下一组开头
      groupKey = others[slot - 1].groupKey;
      for (let i = 0; i < slot; i += 1) {
        if (others[i].groupKey === groupKey) localIndex += 1;
      }
    } else {
      groupKey =
        slot < others.length
          ? others[slot].groupKey
          : others[others.length - 1].groupKey;
      for (let i = 0; i < slot; i += 1) {
        if (others[i].groupKey === groupKey) localIndex += 1;
      }
    }

    return { groupKey, localIndex };
  }, [localGadgets]);

  // 分组拖拽目标位置（"其他"固定在末尾，不参与排序）
  const computeGroupPreview = useCallback((container, clientY, draggedKey) => {
    const sections = [...container.querySelectorAll('[data-group-section]')];
    const draggedSection = sections.find(
      (section) => section.dataset.groupKey === draggedKey
    );
    if (!draggedSection) return null;

    const placeholderHeight = draggedSection.offsetHeight;
    const middles = [];
    let passedPlaceholder = false;
    for (const section of sections) {
      if (section === draggedSection) {
        passedPlaceholder = true;
        continue;
      }
      if (!section.dataset.groupKey) continue;
      const rect = section.getBoundingClientRect();
      const shift = passedPlaceholder ? placeholderHeight : 0;
      middles.push(rect.top - shift + section.offsetHeight / 2);
    }

    let groupIndex = 0;
    while (groupIndex < middles.length && clientY >= middles[groupIndex]) {
      groupIndex += 1;
    }
    return { groupIndex };
  }, []);

  const setPreview = useCallback((next) => {
    const prev = previewRef.current;
    const same =
      prev &&
      next &&
      (next.groupKey !== undefined
        ? prev.groupKey === next.groupKey &&
          prev.localIndex === next.localIndex
        : prev.groupIndex === next.groupIndex);
    if (same) return;
    previewRef.current = next;
    setPreviewState(next);
  }, []);

  const updatePreview = useCallback(
    (clientY) => {
      const container = gadgetListRef.current;
      const current = dragRef.current;
      if (!container || !current) return;

      setPreview(
        current.type === 'group'
          ? computeGroupPreview(container, clientY, current.key)
          : computePreviewTarget(container, clientY, current.index)
      );
    },
    [computeGroupPreview, computePreviewTarget, setPreview]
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

  // 把拖动的项按目标分组与组内位置插回文件顺序，保证组内顺序与文件顺序一致
  const commitGadgetDrag = useCallback(() => {
    const fromIndex = dragRef.current?.index;
    const target = previewRef.current;
    if (fromIndex === undefined || !target) return;

    const dragged = localGadgets[fromIndex];
    const rest = localGadgets.filter((_, i) => i !== fromIndex);
    const { group: _group, ...restFields } = dragged;
    const moved =
      target.groupKey === null
        ? restFields
        : { ...dragged, group: target.groupKey };

    let insertAt = rest.length;
    let seen = 0;
    for (let i = 0; i < rest.length; i += 1) {
      if (getGroupKey(rest[i]) === target.groupKey) {
        if (seen === target.localIndex) {
          insertAt = i;
          break;
        }
        seen += 1;
      }
    }
    if (insertAt === rest.length) {
      for (let i = rest.length - 1; i >= 0; i -= 1) {
        if (getGroupKey(rest[i]) === target.groupKey) {
          insertAt = i + 1;
          break;
        }
      }
    }

    const newGadgets = [
      ...rest.slice(0, insertAt),
      moved,
      ...rest.slice(insertAt),
    ];
    if (newGadgets.every((gadget, i) => gadget === localGadgets[i])) return;

    setLocalGadgets(newGadgets);
    onUpdateGadgets(newGadgets);
  }, [localGadgets, onUpdateGadgets]);

  // 移动整块分组数据，文件的分组顺序即各分组首次出现项的顺序
  const commitGroupDrag = useCallback(() => {
    const fromKey = dragRef.current?.key;
    const target = previewRef.current;
    if (!fromKey || !target) return;

    const groups = [];
    const byKey = new Map();
    const ungrouped = [];
    for (const gadget of localGadgets) {
      const key = getGroupKey(gadget);
      if (key === null) {
        ungrouped.push(gadget);
        continue;
      }
      let bucket = byKey.get(key);
      if (!bucket) {
        bucket = { key, items: [] };
        byKey.set(key, bucket);
        groups.push(bucket);
      }
      bucket.items.push(gadget);
    }

    const fromPos = groups.findIndex((bucket) => bucket.key === fromKey);
    const at = Math.min(target.groupIndex, groups.length - 1);
    if (fromPos === -1 || fromPos === at) return;

    const [block] = groups.splice(fromPos, 1);
    groups.splice(at, 0, block);
    const newGadgets = [...groups.flatMap((bucket) => bucket.items), ...ungrouped];
    if (newGadgets.every((gadget, i) => gadget === localGadgets[i])) return;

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
    dragRef.current = null;
    previewRef.current = null;
    edgeSpeedRef.current = 0;
    smoothedSpeedRef.current = 0;
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    if (autoScrollFrameRef.current !== null) {
      cancelAnimationFrame(autoScrollFrameRef.current);
      autoScrollFrameRef.current = null;
    }
    setDrag(null);
    setPreviewState(null);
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
    (payload, clientY) => {
      let initialPreview;
      if (payload.type === 'group') {
        initialPreview = { groupIndex: existingGroups.indexOf(payload.key) };
      } else {
        const groupKey = getGroupKey(localGadgets[payload.index]);
        let localIndex = 0;
        for (let i = 0; i < payload.index; i += 1) {
          if (getGroupKey(localGadgets[i]) === groupKey) localIndex += 1;
        }
        initialPreview = { groupKey, localIndex };
      }

      dragStartedRef.current = true;
      dragRef.current = payload;
      setPreview(initialPreview);
      setDrag(payload);
      closeMenu();
      pointerYRef.current = clientY;
      edgeSpeedRef.current = 0;
      smoothedSpeedRef.current = 0;
      lastFrameTimeRef.current = 0;
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'grabbing';
      autoScrollFrameRef.current = requestAnimationFrame(runAutoScroll);
    },
    [closeMenu, existingGroups, localGadgets, runAutoScroll, setPreview]
  );

  // gadget 行与分组单元格共用同一套指针拖拽 / 点击菜单逻辑
  const startPointerDrag = useCallback(
    (e, payload) => {
      if (e.button !== 0 || editingIndex !== null || searchTerm) return;

      gestureRef.current = {
        pointerId: e.pointerId,
        payload,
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
          activateDrag(gesture.payload, moveEvent.clientY);
        }

        edgeSpeedRef.current = computeEdgeSpeed(moveEvent.clientY);
        updatePreview(moveEvent.clientY);
      };

      const up = (upEvent) => {
        const gesture = gestureRef.current;
        if (!gesture || upEvent.pointerId !== gesture.pointerId) return;
        if (gesture.active) {
          if (gesture.payload.type === 'group') commitGroupDrag();
          else commitGadgetDrag();
        }
        resetDrag();
      };

      const cancel = () => resetDrag();

      pointerHandlersRef.current = { move, up, cancel };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', cancel);
    },
    [
      editingIndex,
      searchTerm,
      activateDrag,
      computeEdgeSpeed,
      updatePreview,
      commitGadgetDrag,
      commitGroupDrag,
      resetDrag,
    ]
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

  const handleAddToGroup = useCallback(
    (groupKey) => {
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
        ...(groupKey !== null ? { group: groupKey } : {}),
      };

      let insertAt = currentGadgets.length;
      if (groupKey !== null) {
        for (let i = currentGadgets.length - 1; i >= 0; i -= 1) {
          if (getGroupKey(currentGadgets[i]) === groupKey) {
            insertAt = i + 1;
            break;
          }
        }
      }

      const updatedGadgets = reorderByGroup([
        ...currentGadgets.slice(0, insertAt),
        newGadget,
        ...currentGadgets.slice(insertAt),
      ]);
      setLocalGadgets(updatedGadgets);
      setEditingIndex(updatedGadgets.indexOf(newGadget));
      setEditingGadget(newGadget);
      setHighlightedGadget(newGadget);
    },
    [closeMenu, localGadgets, setHighlightedGadget, editingIndex]
  );

  const handleAddGadget = useCallback(
    () => handleAddToGroup(null),
    [handleAddToGroup]
  );

  const handleSaveGadget = useCallback(() => {
    if (editingIndex === null || !editingGadget) return;

    const name = editingGadget.name.trim();
    if (name === '') {
      alert(t('gadget.nameRequired'));
      return;
    }
    if (hasDuplicateName(localGadgets, editingIndex, name)) {
      alert(t('gadget.nameDuplicate', { name }));
      return;
    }
    if (editingGadget.addr.trim() === '') {
      alert(t('gadget.addrRequired'));
      return;
    }

    let formattedAddr = editingGadget.addr.toUpperCase();
    while (formattedAddr.length < 5) {
      formattedAddr = '0' + formattedAddr;
    }

    const { group, ...rest } = editingGadget;
    const trimmedGroup = typeof group === 'string' ? group.trim() : '';
    const gadgetToSave = {
      ...rest,
      addr: formattedAddr,
      ...(trimmedGroup ? { group: trimmedGroup } : {}),
    };

    const updatedLocalGadgets = reorderByGroup(
      localGadgets.map((gadget, i) => (i === editingIndex ? gadgetToSave : gadget))
    );
    setLocalGadgets(updatedLocalGadgets);
    onUpdateGadgets(updatedLocalGadgets);

    setEditingIndex(null);
    setEditingGadget(null);
    setHighlightedGadget(null);
  }, [localGadgets, editingGadget, editingIndex, onUpdateGadgets, setHighlightedGadget, t]);

  const handleRenameGroup = useCallback(
    (oldName, nextName) => {
      const newName = nextName.trim();
      setRenamingGroup(null);
      if (!newName || newName === oldName || existingGroups.includes(newName)) return;

      const updatedGadgets = reorderByGroup(
        localGadgets.map((gadget) =>
          getGroupKey(gadget) === oldName
            ? { ...gadget, group: newName }
            : gadget
        )
      );
      setLocalGadgets(updatedGadgets);
      onUpdateGadgets(updatedGadgets);
    },
    [existingGroups, localGadgets, onUpdateGadgets]
  );

  const handleDeleteGroup = useCallback(
    (name) => {
      setRenamingGroup(null);
      if (!window.confirm(t('gadget.confirmDeleteGroup', { name }))) return;

      const updatedGadgets = reorderByGroup(
        localGadgets.map((gadget) => {
          if (getGroupKey(gadget) !== name) return gadget;
          const { group, ...rest } = gadget;
          return rest;
        })
      );
      setLocalGadgets(updatedGadgets);
      onUpdateGadgets(updatedGadgets);
    },
    [localGadgets, onUpdateGadgets, t]
  );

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
    <div className={`${style.overlay} ${isNarrowScreen ? style.fullscreenOverlay : ''}`}>
      <div className={`${style.managerPanel} ${isNarrowScreen ? style.fullscreenPanel : ''}`}>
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
            <div className={style.actionButtons}>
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
            </div>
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
            <div
              className={`${style.tableHeader} ${hasGroups ? style.withGroupColumn : ''}`}
              data-gadget-table-header
            >
              {hasGroups && <div>{t('gadget.colGroup')}</div>}
              <div>{t('gadget.colName')}</div>
              <div>{t('gadget.colAddress')}</div>
              <div>{t('gadget.colDesc')}</div>
              <div />
            </div>

            {displaySections.map((section) => (
                <div
                  key={section.key ?? '\0__other__'}
                  data-group-section
                  data-group-key={section.key || ''}
                  className={`${style.groupSection} ${
                    hasGroups ? style.withGroupColumn : ''
                  } ${section.placeholder ? style.dragPlaceholder : ''}`}
                >
                  {hasGroups && (
                    <GroupCell
                      name={
                        section.key === null
                          ? t('gadget.otherGroup')
                          : section.key
                      }
                      isOther={section.key === null}
                      groupKey={section.key}
                      isPlaceholder={!!section.placeholder}
                      renaming={renamingGroup?.key === section.key}
                      renameValue={renamingGroup?.value ?? ''}
                      menuOpen={
                        !section.placeholder &&
                        menu?.type === 'group' &&
                        menu.key === section.key
                      }
                      draggable={
                        !section.placeholder &&
                        section.key !== null &&
                        editingIndex === null &&
                        !searchTerm
                      }
                      onToggleMenu={handleToggleMenu}
                      onHandlePointerDown={startPointerDrag}
                      onAddToGroup={handleAddToGroup}
                      onRenameChange={(value) =>
                        setRenamingGroup((prev) => prev && { ...prev, value })
                      }
                      onCommitRename={() =>
                        handleRenameGroup(section.key, renamingGroup?.value ?? '')
                      }
                      onCancelRename={() => setRenamingGroup(null)}
                    />
                  )}

                  <div className={style.groupRows}>
                    {section.items.map(({ gadget, originalIndex, placeholder }) => {
                      const isEditing =
                        !placeholder && editingIndex === originalIndex;
                      const rowKey = `${gadget.name}-${originalIndex}`;

                      if (isEditing && editingGadget) {
                        return (
                          <GadgetEditRow
                            key={rowKey}
                            ref={
                              highlightedGadget &&
                              highlightedGadget.name === gadget.name
                                ? highlightedGadgetRef
                                : null
                            }
                            editingGadget={editingGadget}
                            isHighlighted={
                              !!(
                                highlightedGadget &&
                                highlightedGadget.name === gadget.name
                              )
                            }
                            newTag={newTag}
                            existingGroups={existingGroups}
                            nameDuplicate={isDuplicateName}
                            onSave={handleSaveGadget}
                            onCancel={handleCancelEdit}
                            onChange={handleGadgetChange}
                            onTagChange={handleTagChange}
                            onAddTag={handleAddTag}
                            onRemoveTag={handleRemoveTag}
                          />
                        );
                      }

                      return (
                        <GadgetRow
                          key={rowKey}
                          ref={
                            highlightedGadget &&
                            highlightedGadget.name === gadget.name
                              ? highlightedGadgetRef
                              : null
                          }
                          gadget={gadget}
                          index={originalIndex}
                          groupKey={section.key}
                          isHighlighted={
                            !!(
                              highlightedGadget &&
                              highlightedGadget.name === gadget.name
                            )
                          }
                          isPlaceholder={!!placeholder}
                          menuOpen={
                            !placeholder &&
                            menu?.type === 'gadget' &&
                            menu.index === originalIndex
                          }
                          draggable={
                            !section.placeholder &&
                            !placeholder &&
                            editingIndex === null &&
                            !searchTerm
                          }
                          onToggleMenu={handleToggleMenu}
                          onHandlePointerDown={startPointerDrag}
                        />
                      );
                    })}
                  </div>
                </div>
            ))}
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
            {menu.type === 'group' ? (
              <>
                <div className={style.menuHint}>{t('gadget.groupMenuHint')}</div>
                <button
                  type="button"
                  role="menuitem"
                  className={style.menuItem}
                  onClick={() => {
                    closeMenu();
                    setRenamingGroup({ key: menu.key, value: menu.key });
                  }}
                >
                  <Svg size={14} icon="edit" />
                  {t('gadget.renameGroup')}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={`${style.menuItem} ${style.dangerMenuItem}`}
                  onClick={() => {
                    closeMenu();
                    handleDeleteGroup(menu.key);
                  }}
                >
                  <Svg size={14} icon="delete" />
                  {t('gadget.deleteGroup')}
                </button>
              </>
            ) : (
              <>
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
              </>
            )}
          </div>,
          document.body
        )}
    </div>
  );
}

function GroupCell({
  name,
  groupKey,
  isOther,
  isPlaceholder,
  renaming,
  renameValue,
  menuOpen,
  draggable,
  onToggleMenu,
  onHandlePointerDown,
  onAddToGroup,
  onRenameChange,
  onCommitRename,
  onCancelRename,
}) {
  const t = useTranslation();
  const inputRef = useRef(null);
  const cancelledRef = useRef(false);

  useEffect(() => {
    if (renaming) {
      cancelledRef.current = false;
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [renaming]);

  if (renaming) {
    return (
      <div className={style.groupCell}>
        <input
          ref={inputRef}
          type="text"
          value={renameValue}
          onChange={(e) => onRenameChange(e.target.value)}
          onBlur={() => {
            if (!cancelledRef.current) onCommitRename();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onCommitRename();
            else if (e.key === 'Escape') {
              e.preventDefault();
              cancelledRef.current = true;
              onCancelRename();
            }
          }}
          className={style.groupRenameInput}
          title={t('gadget.renameGroupTitle')}
        />
      </div>
    );
  }

  return (
    <div
      className={`${style.groupCell} ${isOther ? style.otherGroupCell : ''} ${
        isPlaceholder ? style.dragPlaceholder : ''
      }`}
    >
      <span className={style.groupName} title={name}>
        {name}
      </span>
      {!isPlaceholder && (
        <div className={style.groupActions}>
          <button
            type="button"
            onClick={() => onAddToGroup(groupKey)}
            className={style.groupAddButton}
            title={t('gadget.addToGroup')}
            aria-label={t('gadget.addToGroup')}
          >
            <Svg size={14} icon="add" />
          </button>
          {!isOther && (
            <button
              type="button"
              data-gadget-menu-trigger
              onPointerDown={
                draggable
                  ? (e) => onHandlePointerDown(e, { type: 'group', key: groupKey })
                  : undefined
              }
              onClick={(e) => onToggleMenu(e, { type: 'group', key: groupKey })}
              className={`${style.moreButton} ${menuOpen ? style.moreButtonActive : ''} ${
                draggable ? style.dragHandle : ''
              }`}
              title={t('gadget.groupDragHint')}
              aria-label={t('gadget.more')}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
            >
              <Svg size={18} icon="more" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function GadgetRow({
  ref,
  gadget,
  index,
  groupKey,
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
      data-group={groupKey || ''}
      className={rowClass}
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
          onPointerDown={
            draggable
              ? (e) => onHandlePointerDown(e, { type: 'gadget', index })
              : undefined
          }
          onClick={(e) => onToggleMenu(e, { type: 'gadget', index })}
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
  existingGroups,
  nameDuplicate,
  onSave,
  onCancel,
  onChange,
  onTagChange,
  onAddTag,
  onRemoveTag,
}) {
  const t = useTranslation();
  const descRef = useRef(null);

  // 按描述实际内容高度确定初始高度（含自动换行与手动换行），仍可手动拖拽调整
  useLayoutEffect(() => {
    const el = descRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const border = el.offsetHeight - el.clientHeight;
    el.style.height = `${Math.max(el.scrollHeight + border, 54)}px`;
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
          className={`${style.inlineInput} ${style.nameInput} ${
            nameDuplicate ? style.nameInputDuplicate : ''
          }`}
          placeholder={t('gadget.name')}
          title={nameDuplicate ? t('gadget.nameDuplicateHint') : undefined}
        />
        {nameDuplicate && (
          <div className={style.nameDuplicateHint}>
            {t('gadget.nameDuplicateHint')}
          </div>
        )}
        <input
          type="text"
          list="gadget-group-options"
          value={editingGadget.group || ''}
          onChange={(e) => onChange('group', e.target.value)}
          className={`${style.inlineInput} ${style.groupInput}`}
          placeholder={t('gadget.groupPlaceholder')}
          title={t('gadget.groupPlaceholder')}
        />
        <datalist id="gadget-group-options">
          {existingGroups.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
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
          rows="1"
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
