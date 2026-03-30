import { ChangeDetectionStrategy, Component, inject, signal, effect, computed } from '@angular/core';
import { TaskService, Group, Task, Comment } from './task.service';
import { loginWithGoogle, logout } from '../firebase';
import { FormsModule } from '@angular/forms';
import { CommonModule } from '@angular/common';
import { MatIconModule } from '@angular/material/icon';
import { Timestamp } from 'firebase/firestore';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-root',
  standalone: true,
  imports: [FormsModule, CommonModule, MatIconModule],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  taskService = inject(TaskService);
  
  selectedGroup = signal<Group | null>(null);
  
  newGroupName = signal('');
  newGroupError = signal('');
  joinGroupId = signal('');
  
  newTaskTitle = signal('');
  newTaskError = signal('');
  newTaskDescription = signal('');
  newTaskAssignedTo = signal('');
  newTaskPriority = signal<'low' | 'medium' | 'high'>('medium');
  newTaskDueDate = signal('');
  
  sortBy = signal<'createdAt' | 'priority' | 'dueDate'>('createdAt');
  
  taskTab = signal<'active' | 'completed'>('active');
  filterStatus = signal<'all' | 'pending' | 'in-progress'>('all');
  filterAssignee = signal<string>('all');
  
  showMembersModal = signal(false);
  showProfileModal = signal(false);
  showDeleteGroupModal = signal(false);
  
  viewMode = signal<'list' | 'kanban' | 'calendar'>('list');
  draggedTask = signal<Task | null>(null);
  
  calendarDate = signal(new Date());
  
  profileName = signal('');
  profileAvatarUrl = signal('');
  
  expandedTaskId = signal<string | null>(null);
  taskComments = signal<Record<string, Comment[]>>({});
  newCommentText = signal<Record<string, string>>({});
  
  showNotifications = signal(false);
  
  unreadNotificationsCount = computed(() => {
    return this.taskService.notifications().filter(n => !n.read).length;
  });

  isAdmin = computed(() => {
    const group = this.selectedGroup();
    const user = this.taskService.user();
    if (!group || !user) return false;
    return group.admins?.includes(user.uid) || group.createdBy === user.uid;
  });

  pendingTasks = computed(() => this.sortedTasks().filter(t => t.status === 'pending'));
  inProgressTasks = computed(() => this.sortedTasks().filter(t => t.status === 'in-progress'));
  completedTasks = computed(() => this.sortedTasks().filter(t => t.status === 'completed'));

  calendarTasks = computed(() => {
    const tasks = this.taskService.tasks();
    const current = this.calendarDate();
    const currentStr = current.toISOString().split('T')[0];
    return tasks.filter(t => t.dueDate === currentStr);
  });

  overdueTasks = computed(() => {
    const tasks = this.taskService.tasks();
    const todayStr = new Date().toISOString().split('T')[0];
    return tasks.filter(t => t.status !== 'completed' && t.dueDate && t.dueDate < todayStr);
  });

  sortedTasks = computed(() => {
    let tasks = [...this.taskService.tasks()];
    
    // Filter by Tab (Active vs Completed)
    if (this.taskTab() === 'active') {
      tasks = tasks.filter(t => t.status !== 'completed');
    } else {
      tasks = tasks.filter(t => t.status === 'completed');
    }

    // Filter by Status (only in active tab)
    if (this.taskTab() === 'active' && this.filterStatus() !== 'all') {
      tasks = tasks.filter(t => t.status === this.filterStatus());
    }

    // Filter by Assignee
    if (this.filterAssignee() !== 'all') {
      if (this.filterAssignee() === 'unassigned') {
        tasks = tasks.filter(t => !t.assignedTo);
      } else {
        tasks = tasks.filter(t => t.assignedTo === this.filterAssignee());
      }
    }

    const sort = this.sortBy();
    
    return tasks.sort((a, b) => {
      if (sort === 'priority') {
        const priorityWeight = { 'high': 3, 'medium': 2, 'low': 1 };
        return priorityWeight[b.priority] - priorityWeight[a.priority];
      } else if (sort === 'dueDate') {
        if (!a.dueDate) return 1;
        if (!b.dueDate) return -1;
        return new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime();
      } else {
        const timeA = a.createdAt ? (a.createdAt as Timestamp).toMillis() : 0;
        const timeB = b.createdAt ? (b.createdAt as Timestamp).toMillis() : 0;
        return timeB - timeA;
      }
    });
  });

  unsubscribeTasks: (() => void) | null = null;
  unsubscribeComments: Record<string, () => void> = {};

  constructor() {
    effect(() => {
      const group = this.selectedGroup();
      if (this.unsubscribeTasks) {
        this.unsubscribeTasks();
        this.unsubscribeTasks = null;
      }
      if (group) {
        this.unsubscribeTasks = this.taskService.subscribeToTasks(group.id);
      }
    });
  }

  async login() {
    try {
      await loginWithGoogle();
      this.taskService.requestNotificationPermission();
    } catch (error) {
      console.error('Login error', error);
    }
  }

  async logout() {
    await logout();
    this.selectedGroup.set(null);
  }

  async createGroup() {
    if (!this.newGroupName().trim()) {
      this.newGroupError.set('O nome do grupo é obrigatório.');
      return;
    }
    this.newGroupError.set('');
    await this.taskService.createGroup(this.newGroupName().trim());
    this.newGroupName.set('');
  }

  async joinGroup() {
    if (this.joinGroupId().trim()) {
      await this.taskService.joinGroup(this.joinGroupId().trim());
      this.joinGroupId.set('');
    }
  }

  selectGroup(group: Group) {
    this.selectedGroup.set(group);
  }

  async deleteCurrentGroup() {
    const group = this.selectedGroup();
    if (group) {
      await this.taskService.deleteGroup(group.id);
      this.selectedGroup.set(null);
      this.showDeleteGroupModal.set(false);
    }
  }

  async createTask() {
    if (!this.newTaskTitle().trim()) {
      this.newTaskError.set('O título da tarefa é obrigatório.');
      return;
    }
    this.newTaskError.set('');
    const group = this.selectedGroup();
    if (group) {
      await this.taskService.createTask(
        group.id, 
        this.newTaskTitle().trim(), 
        this.newTaskDescription().trim(), 
        this.newTaskAssignedTo(),
        this.newTaskPriority(),
        this.newTaskDueDate()
      );
      this.newTaskTitle.set('');
      this.newTaskDescription.set('');
      this.newTaskAssignedTo.set('');
      this.newTaskPriority.set('medium');
      this.newTaskDueDate.set('');
    }
  }

  getAssignedUserName(uid: string | undefined): string {
    if (!uid) return 'Não atribuído';
    const group = this.selectedGroup();
    if (!group || !group.memberDetails) return 'Membro';
    const member = group.memberDetails.find(m => m.uid === uid);
    return member ? member.name : 'Membro';
  }

  async updateTaskStatus(task: Task, status: 'pending' | 'in-progress' | 'completed') {
    await this.taskService.updateTaskStatus(task, status);
  }

  async deleteTask(task: Task) {
    await this.taskService.deleteTask(task.id);
  }

  toggleTaskComments(taskId: string) {
    if (this.expandedTaskId() === taskId) {
      this.expandedTaskId.set(null);
    } else {
      this.expandedTaskId.set(taskId);
      if (!this.unsubscribeComments[taskId]) {
        this.unsubscribeComments[taskId] = this.taskService.subscribeToComments(taskId, (comments) => {
          this.taskComments.update(curr => ({ ...curr, [taskId]: comments }));
        });
      }
    }
  }

  async addComment(taskId: string) {
    const text = this.newCommentText()[taskId];
    if (text && text.trim()) {
      await this.taskService.addComment(taskId, text.trim());
      this.newCommentText.update(curr => ({ ...curr, [taskId]: '' }));
    }
  }

  updateCommentText(taskId: string, text: string) {
    this.newCommentText.update(curr => ({ ...curr, [taskId]: text }));
  }

  toggleNotifications() {
    this.showNotifications.set(!this.showNotifications());
  }

  markNotificationRead(id: string) {
    this.taskService.markNotificationRead(id);
  }

  openProfileModal() {
    const user = this.taskService.user();
    if (user) {
      this.profileName.set(user.displayName || '');
      this.profileAvatarUrl.set(user.photoURL || '');
      this.showProfileModal.set(true);
    }
  }

  async saveProfile() {
    await this.taskService.updateUserProfile(this.profileName(), this.profileAvatarUrl());
    this.showProfileModal.set(false);
  }

  async promoteToAdmin(memberId: string) {
    const group = this.selectedGroup();
    if (group) {
      await this.taskService.promoteToAdmin(group.id, memberId);
    }
  }

  async removeMember(memberId: string) {
    const group = this.selectedGroup();
    if (group) {
      await this.taskService.removeMember(group.id, memberId);
    }
  }

  // Drag and Drop
  onDragStart(task: Task) {
    this.draggedTask.set(task);
  }

  onDragOver(event: DragEvent) {
    event.preventDefault();
  }

  onDrop(event: DragEvent, status: 'pending' | 'in-progress' | 'completed') {
    event.preventDefault();
    const task = this.draggedTask();
    if (task && task.status !== status) {
      this.updateTaskStatus(task, status);
    }
    this.draggedTask.set(null);
  }

  // Calendar
  prevDay() {
    const d = new Date(this.calendarDate());
    d.setDate(d.getDate() - 1);
    this.calendarDate.set(d);
  }

  nextDay() {
    const d = new Date(this.calendarDate());
    d.setDate(d.getDate() + 1);
    this.calendarDate.set(d);
  }

  today() {
    this.calendarDate.set(new Date());
  }
}
