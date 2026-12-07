import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import DailyTaskItem from './DailyTaskItem';
import dailyplannerContext from './context/dailyplanner-context';
import { SET_TASKS } from './context/dailyplanner-actions';
import { updateTask, loadDate, moveTasksBetweenDates } from '../../utils/Firebase';

vi.mock('../../utils/Firebase', () => ({
  updateTask: vi.fn(),
  getDbDateKey: vi.fn((date) => date ? `${date.getDate()}-${date.getMonth() + 1}-${date.getFullYear()}` : ''),
  initDate: vi.fn(),
  ensureDateKeyExists: vi.fn(),
  loadDate: vi.fn().mockResolvedValue({}),
  updateDateTasks: vi.fn().mockResolvedValue(true),
  moveTasksBetweenDates: vi.fn().mockResolvedValue(true),
  compactDateTasks: vi.fn((tasks) => {
    const nonEmpty = (tasks || []).filter(t => t && t.text && typeof t.text === 'string' && t.text.trim() !== '');
    const compacted = [...nonEmpty];
    while (compacted.length < 12) {
      compacted.push({ checkIndex: 0, checked: false, text: '' });
    }
    return compacted;
  })
}));

// Removed DebouncedTextArea mock as DailyTaskItem uses MUI TextareaAutosize

// Mock useAuth
vi.mock('../../hooks/useAuth', () => ({
  default: () => ({ currentUser: { uid: 'user123' } })
}));

describe('DailyTaskItem', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    loadDate.mockResolvedValue({});
    moveTasksBetweenDates.mockResolvedValue(true);
  });

  const defaultProps = {
    task: { text: 'Test Task', checkIndex: 0 },
    index: 0,
    showDragHandle: true,
    forceShowActions: true,
    date: new Date(2026, 7, 5),
    provided: {
      innerRef: vi.fn(),
      draggableProps: {},
      dragHandleProps: {}
    }
  };

  it('renders task text', () => {
    render(<DailyTaskItem {...defaultProps} />);
    expect(screen.getByRole('textbox')).toHaveValue('Test Task');
  });

  it('handleAssignGroup updates task in-place and does not clear it', async () => {
    // We render the component with a GroupAssigner mock to trigger the assign group directly
    vi.mock('../../components/GroupAssigner', () => ({
      __esModule: true,
      default: ({ onAssignGroup }) => (
        <button 
          data-testid="mock-assign-group" 
          onClick={() => onAssignGroup('group-123')}
        >
          Assign Group
        </button>
      )
    }));

    render(<DailyTaskItem {...defaultProps} />);
    
    // Open context menu
    const moreBtn = screen.getByTitle('More actions');
    fireEvent.click(moreBtn);

    // Open group assigner
    const assignMenuBtn = screen.getByText('Assign group');
    fireEvent.click(assignMenuBtn);

    // Trigger the assign
    const mockAssignBtn = await screen.findByTestId('mock-assign-group');
    fireEvent.click(mockAssignBtn);

    // Should call updateTask with the groupId
    expect(updateTask).toHaveBeenCalledWith(
      expect.any(Date),
      0,
      { text: 'Test Task', checkIndex: 0, groupId: 'group-123' }
    );

    // The task text should still be rendered (not cleared)
    expect(screen.getByRole('textbox')).toHaveValue('Test Task');
  });

  describe('Move to today', () => {
    it('renders as the first menu option directly above Move to date...', () => {
      render(<DailyTaskItem {...defaultProps} onMoveToDate={vi.fn()} onRemoveDate={vi.fn()} />);
      fireEvent.click(screen.getByTitle('More actions'));

      const menuItems = screen.getAllByRole('menuitem');
      const labels = menuItems.map(item => item.textContent);
      expect(labels).toEqual([
        'Move to today',
        'Move to date...',
        'Move to next day',
        'Assign group',
        'Remove date'
      ]);
    });

    it('is disabled when the task is already on today and does not trigger a move', () => {
      const onMoveToDate = vi.fn();
      const today = new Date();
      render(<DailyTaskItem {...defaultProps} date={today} onMoveToDate={onMoveToDate} />);

      fireEvent.click(screen.getByTitle('More actions'));
      const moveToTodayItem = screen.getByRole('menuitem', { name: 'Move to today' });
      expect(moveToTodayItem).toHaveAttribute('aria-disabled', 'true');

      fireEvent.click(moveToTodayItem);
      expect(onMoveToDate).not.toHaveBeenCalled();
      expect(moveTasksBetweenDates).not.toHaveBeenCalled();
    });

    it('is enabled for a past date in Tasks View and calls onMoveToDate with today', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 7, 10, 9, 30, 0));

      const onMoveToDate = vi.fn();
      const pastDate = new Date(2026, 7, 5);
      const task = { text: 'Overdue Task', checkIndex: 0, groupId: 'group-1' };
      render(<DailyTaskItem {...defaultProps} task={task} index={3} date={pastDate} onMoveToDate={onMoveToDate} />);

      fireEvent.click(screen.getByTitle('More actions'));
      const moveToTodayItem = screen.getByRole('menuitem', { name: 'Move to today' });
      expect(moveToTodayItem).not.toHaveAttribute('aria-disabled', 'true');

      fireEvent.click(moveToTodayItem);

      expect(onMoveToDate).toHaveBeenCalledTimes(1);
      const [calledTask, calledIndex, calledTargetDate, calledSourceDate] = onMoveToDate.mock.calls[0];
      expect(calledTask).toEqual(task);
      expect(calledIndex).toBe(3);
      expect(calledTargetDate.getFullYear()).toBe(2026);
      expect(calledTargetDate.getMonth()).toBe(7);
      expect(calledTargetDate.getDate()).toBe(10);
      expect(calledSourceDate).toBe(pastDate);

      vi.useRealTimers();
    });

    it('moves task to today atomically from Daily Planner View when viewing a non-today date', async () => {
      const today = new Date();
      const yesterday = new Date(today);
      yesterday.setDate(today.getDate() - 1);

      const expectedSourceKey = `${yesterday.getDate()}-${yesterday.getMonth() + 1}-${yesterday.getFullYear()}`;
      const expectedTodayKey = `${today.getDate()}-${today.getMonth() + 1}-${today.getFullYear()}`;

      loadDate.mockResolvedValueOnce({
        tasks: [
          { text: 'Existing today task', checkIndex: 0, checked: false },
          { text: '', checkIndex: 0, checked: false }
        ]
      });

      const dispatch = vi.fn();
      const state = {
        currentDate: yesterday,
        time: '09:00',
        tasks: [
          { text: 'Yesterday task', checkIndex: 0, checked: false, groupId: 'g1' },
          { text: 'Second yesterday task', checkIndex: 0, checked: false }
        ]
      };

      render(
        <dailyplannerContext.Provider value={{ state, dispatch }}>
          <DailyTaskItem
            task={state.tasks[0]}
            index={0}
            forceShowActions={true}
          />
        </dailyplannerContext.Provider>
      );

      fireEvent.click(screen.getByTitle('More actions'));
      const moveToTodayItem = screen.getByRole('menuitem', { name: 'Move to today' });
      expect(moveToTodayItem).not.toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(moveToTodayItem);

      await waitFor(() => {
        expect(moveTasksBetweenDates).toHaveBeenCalledTimes(1);
      });

      const [sourceKey, sourceTasks, targetKey, targetTasks] = moveTasksBetweenDates.mock.calls[0];
      expect(sourceKey).toBe(expectedSourceKey);
      expect(targetKey).toBe(expectedTodayKey);
      expect(sourceTasks[0]).toEqual(expect.objectContaining({ text: 'Second yesterday task' }));
      expect(targetTasks[0]).toEqual(expect.objectContaining({ text: 'Existing today task' }));
      expect(targetTasks[1]).toEqual(expect.objectContaining({ text: 'Yesterday task', groupId: 'g1' }));

      expect(dispatch).toHaveBeenCalledWith({
        type: SET_TASKS,
        payload: sourceTasks
      });
    });

    it('does not clear local tasks in Daily Planner View if moveTasksBetweenDates fails', async () => {
      const today = new Date();
      const yesterday = new Date(today);
      yesterday.setDate(today.getDate() - 1);

      moveTasksBetweenDates.mockResolvedValueOnce(false);

      const dispatch = vi.fn();
      const state = {
        currentDate: yesterday,
        time: '09:00',
        tasks: [{ text: 'Keep safe', checkIndex: 0, checked: false }]
      };

      render(
        <dailyplannerContext.Provider value={{ state, dispatch }}>
          <DailyTaskItem
            task={state.tasks[0]}
            index={0}
            forceShowActions={true}
          />
        </dailyplannerContext.Provider>
      );

      fireEvent.click(screen.getByTitle('More actions'));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Move to today' }));

      await waitFor(() => {
        expect(moveTasksBetweenDates).toHaveBeenCalledTimes(1);
      });
      expect(dispatch).not.toHaveBeenCalled();
    });

    it('cancels pending debounced text edits and moves the latest text when moving to today', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 7, 10, 9, 30, 0));

      const onMoveToDate = vi.fn();
      const onTaskUpdate = vi.fn();
      const pastDate = new Date(2026, 7, 5);

      const { unmount } = render(
        <DailyTaskItem
          {...defaultProps}
          date={pastDate}
          task={{ text: 'Draft', checkIndex: 0 }}
          onTaskUpdate={onTaskUpdate}
          onMoveToDate={onMoveToDate}
        />
      );

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Draft edited' } });
      fireEvent.click(screen.getByTitle('More actions'));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Move to today' }));

      expect(onMoveToDate).toHaveBeenCalledTimes(1);
      expect(onMoveToDate.mock.calls[0][0]).toEqual(expect.objectContaining({ text: 'Draft edited' }));

      unmount();
      vi.advanceTimersByTime(400);

      // Must never flush stale text back into the old source slot
      expect(onTaskUpdate).not.toHaveBeenCalled();
      expect(updateTask).not.toHaveBeenCalled();

      vi.useRealTimers();
    });
  });

  describe('Remove date', () => {
    it('is not shown when onRemoveDate is not provided (daily planner view)', () => {
      render(<DailyTaskItem {...defaultProps} />);
      fireEvent.click(screen.getByTitle('More actions'));
      expect(screen.queryByText('Remove date')).not.toBeInTheDocument();
    });

    it('is shown for an ungrouped task when onRemoveDate is provided', () => {
      render(<DailyTaskItem {...defaultProps} onRemoveDate={vi.fn()} />);
      fireEvent.click(screen.getByTitle('More actions'));
      expect(screen.getByText('Remove date')).toBeInTheDocument();
    });

    it('calls onRemoveDate with the task, index and date', () => {
      const onRemoveDate = vi.fn();
      const task = { text: 'Grouped Task', checkIndex: 0, groupId: 'group-123' };
      render(<DailyTaskItem {...defaultProps} task={task} index={2} onRemoveDate={onRemoveDate} />);

      fireEvent.click(screen.getByTitle('More actions'));
      fireEvent.click(screen.getByText('Remove date'));

      expect(onRemoveDate).toHaveBeenCalledWith(task, 2, defaultProps.date);
      expect(updateTask).not.toHaveBeenCalled();
    });
  });

  it('does not write to Firebase or initialize date on blur when empty and unchanged', () => {
    const emptyProps = {
      ...defaultProps,
      task: { text: '', checkIndex: 0 }
    };
    render(<DailyTaskItem {...emptyProps} />);

    const textbox = screen.getByRole('textbox');
    fireEvent.focus(textbox);
    fireEvent.blur(textbox);

    expect(updateTask).not.toHaveBeenCalled();
  });

  it('flushes pending text edit to the original date when date changes within debounce window', () => {
    vi.useFakeTimers();
    const date1 = new Date(2026, 7, 5);
    const date2 = new Date(2026, 7, 6);

    const { rerender } = render(
      <DailyTaskItem {...defaultProps} date={date1} task={{ text: 'Day 1', checkIndex: 0 }} />
    );

    const textbox = screen.getByRole('textbox');
    fireEvent.change(textbox, { target: { value: 'Day 1 edited' } });

    // Switch to Day 2 before 300ms debounce fires
    rerender(
      <DailyTaskItem {...defaultProps} date={date2} task={{ text: 'Day 2', checkIndex: 0 }} />
    );

    vi.advanceTimersByTime(350);

    // Must write to date1 only, never overwriting date2
    expect(updateTask).toHaveBeenCalledTimes(1);
    expect(updateTask).toHaveBeenCalledWith(date1, 0, { text: 'Day 1 edited' });
    vi.useRealTimers();
  });
});
