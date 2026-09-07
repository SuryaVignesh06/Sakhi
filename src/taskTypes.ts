/**
 * The task record, shared by everything that shows work.
 *
 * This used to live inside TasksView.tsx, which meant deleting that page would
 * have taken the type with it. Tasks are now kept in the Calendar; the shape
 * lives here so the Planner and the dashboard depend on the data, not on a
 * particular screen.
 */

export interface Subtask {
  id: string;
  title: string;
  completed: boolean;
}

export interface TaskItem {
  id: string;
  title: string;
  description: string;
  status: 'Inbox' | 'Not Started' | 'In Progress' | 'Waiting' | 'Blocked' | 'Completed' | 'Cancelled' | 'Archived';
  priority: 'Critical' | 'High' | 'Medium' | 'Low' | 'None';
  category: 'Personal' | 'Work' | 'Study' | 'Coding' | 'Meetings' | 'Finance' | 'Health' | 'Shopping' | 'Travel';
  project: 'Sakhi' | 'Portfolio' | 'College' | 'Hackathon' | 'Internship' | 'Research';
  dueDate: string;
  estimatedTime: string;
  subtasks: Subtask[];
  dependencies: string[];
  notes: string;
}
