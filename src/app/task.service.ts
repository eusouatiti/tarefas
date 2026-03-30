import { Injectable, signal } from '@angular/core';
import { auth, db } from '../firebase';
import { collection, doc, onSnapshot, setDoc, updateDoc, deleteDoc, query, where, serverTimestamp, getDoc, getDocs, Timestamp } from 'firebase/firestore';
import { onAuthStateChanged, User, updateProfile } from 'firebase/auth';

export interface Group {
  id: string;
  name: string;
  members: string[];
  admins?: string[];
  memberDetails?: { uid: string; name: string; photoURL?: string }[];
  createdBy: string;
  createdAt: unknown;
}

export interface Task {
  id: string;
  title: string;
  description?: string;
  status: 'pending' | 'in-progress' | 'completed';
  priority: 'low' | 'medium' | 'high';
  dueDate?: string;
  groupId: string;
  assignedTo?: string;
  createdBy: string;
  createdAt: unknown;
}

export interface Comment {
  id: string;
  text: string;
  createdBy: string;
  createdAt: unknown;
}

export interface Notification {
  id: string;
  userId: string;
  message: string;
  read: boolean;
  createdAt: unknown;
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: unknown;
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData.map(provider => ({
        providerId: provider.providerId,
        displayName: provider.displayName,
        email: provider.email,
        photoUrl: provider.photoURL
      })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

@Injectable({ providedIn: 'root' })
export class TaskService {
  user = signal<User | null>(null);
  isAuthReady = signal<boolean>(false);
  
  groups = signal<Group[]>([]);
  tasks = signal<Task[]>([]);
  notifications = signal<Notification[]>([]);
  
  error = signal<string | null>(null);

  constructor() {
    onAuthStateChanged(auth, (user) => {
      this.user.set(user);
      this.isAuthReady.set(true);
      if (user) {
        this.subscribeToGroups();
        this.subscribeToNotifications();
      } else {
        this.groups.set([]);
        this.tasks.set([]);
        this.notifications.set([]);
      }
    });
  }

  private subscribeToGroups() {
    const user = this.user();
    if (!user) return;

    const q = query(collection(db, 'groups'), where('members', 'array-contains', user.uid));
    onSnapshot(q, (snapshot) => {
      const groupsData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Group));
      this.groups.set(groupsData);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'groups');
    });
  }

  subscribeToTasks(groupId: string) {
    const user = this.user();
    if (!user) return () => undefined;

    const q = query(collection(db, 'tasks'), where('groupId', '==', groupId));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const tasksData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Task));
      this.tasks.set(tasksData);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'tasks');
    });
    
    return unsubscribe;
  }

  async createGroup(name: string) {
    const user = this.user();
    if (!user) return;
    
    const newGroupRef = doc(collection(db, 'groups'));
    try {
      await setDoc(newGroupRef, {
        name,
        members: [user.uid],
        admins: [user.uid],
        memberDetails: [{ uid: user.uid, name: user.displayName || 'Usuário', photoURL: user.photoURL || '' }],
        createdBy: user.uid,
        createdAt: serverTimestamp()
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'groups');
    }
  }

  async joinGroup(groupId: string) {
    const user = this.user();
    if (!user) return;
    
    const groupRef = doc(db, 'groups', groupId);
    try {
      const groupSnap = await getDoc(groupRef);
      if (groupSnap.exists()) {
        const groupData = groupSnap.data() as Group;
        if (!groupData.members.includes(user.uid)) {
          const newMemberDetails = groupData.memberDetails ? [...groupData.memberDetails] : [];
          newMemberDetails.push({ uid: user.uid, name: user.displayName || 'Usuário', photoURL: user.photoURL || '' });
          await updateDoc(groupRef, {
            members: [...groupData.members, user.uid],
            memberDetails: newMemberDetails
          });
        }
      } else {
        throw new Error('Group not found');
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `groups/${groupId}`);
    }
  }

  async promoteToAdmin(groupId: string, memberId: string) {
    try {
      const groupRef = doc(db, 'groups', groupId);
      const groupSnap = await getDoc(groupRef);
      if (groupSnap.exists()) {
        const admins = groupSnap.data()['admins'] || [];
        if (!admins.includes(memberId)) {
          await updateDoc(groupRef, { admins: [...admins, memberId] });
        }
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `groups/${groupId}`);
    }
  }

  async removeMember(groupId: string, memberId: string) {
    try {
      const groupRef = doc(db, 'groups', groupId);
      const groupSnap = await getDoc(groupRef);
      if (groupSnap.exists()) {
        const members = groupSnap.data()['members'] || [];
        const admins = groupSnap.data()['admins'] || [];
        const memberDetails = groupSnap.data()['memberDetails'] || [];
        await updateDoc(groupRef, { 
          members: members.filter((m: string) => m !== memberId),
          admins: admins.filter((a: string) => a !== memberId),
          memberDetails: memberDetails.filter((m: { uid: string }) => m.uid !== memberId)
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `groups/${groupId}`);
    }
  }

  async deleteGroup(groupId: string) {
    try {
      // Delete all tasks in the group first
      const tasksQuery = query(collection(db, 'tasks'), where('groupId', '==', groupId));
      const tasksSnapshot = await getDocs(tasksQuery);
      const deletePromises = tasksSnapshot.docs.map(docSnap => deleteDoc(docSnap.ref));
      await Promise.all(deletePromises);

      // Delete the group
      await deleteDoc(doc(db, 'groups', groupId));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `groups/${groupId}`);
    }
  }

  async updateUserProfile(displayName: string, photoURL: string) {
    const user = this.user();
    if (!user) return;
    try {
      await updateProfile(user, { displayName, photoURL });
      this.user.set({ ...user, displayName, photoURL } as User);
    } catch (error) {
      console.error('Error updating profile', error);
    }
  }

  requestNotificationPermission() {
    if ('Notification' in window && Notification.permission !== 'granted' && Notification.permission !== 'denied') {
      Notification.requestPermission();
    }
  }

  private triggerBrowserNotification(title: string, body: string) {
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(title, { body, icon: '/favicon.ico' });
    }
  }

  private subscribeToNotifications() {
    const user = this.user();
    if (!user) return;

    const q = query(collection(db, 'notifications'), where('userId', '==', user.uid));
    let initialLoad = true;
    
    onSnapshot(q, (snapshot) => {
      const notifs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Notification));
      notifs.sort((a, b) => {
        const timeA = a.createdAt ? (a.createdAt as Timestamp).toMillis() : 0;
        const timeB = b.createdAt ? (b.createdAt as Timestamp).toMillis() : 0;
        return timeB - timeA;
      });
      this.notifications.set(notifs);

      if (!initialLoad) {
        snapshot.docChanges().forEach((change) => {
          if (change.type === 'added') {
            const data = change.doc.data();
            if (!data['read']) {
              this.triggerBrowserNotification('Nova Notificação', data['message']);
            }
          }
        });
      }
      initialLoad = false;
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'notifications');
    });
  }

  async markNotificationRead(notificationId: string) {
    try {
      await updateDoc(doc(db, 'notifications', notificationId), { read: true });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `notifications/${notificationId}`);
    }
  }

  async createNotification(userId: string, message: string) {
    try {
      await setDoc(doc(collection(db, 'notifications')), {
        userId,
        message,
        read: false,
        createdAt: serverTimestamp()
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'notifications');
    }
  }

  subscribeToComments(taskId: string, callback: (comments: Comment[]) => void) {
    const q = query(collection(db, `tasks/${taskId}/comments`));
    return onSnapshot(q, (snapshot) => {
      const comments = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Comment));
      comments.sort((a, b) => {
        const timeA = a.createdAt ? (a.createdAt as Timestamp).toMillis() : 0;
        const timeB = b.createdAt ? (b.createdAt as Timestamp).toMillis() : 0;
        return timeA - timeB;
      });
      callback(comments);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, `tasks/${taskId}/comments`);
    });
  }

  async addComment(taskId: string, text: string) {
    const user = this.user();
    if (!user) return;
    try {
      await setDoc(doc(collection(db, `tasks/${taskId}/comments`)), {
        text,
        createdBy: user.uid,
        createdAt: serverTimestamp()
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `tasks/${taskId}/comments`);
    }
  }

  async createTask(groupId: string, title: string, description = '', assignedTo = '', priority: 'low' | 'medium' | 'high' = 'medium', dueDate = '') {
    const user = this.user();
    if (!user) return;
    
    const newTaskRef = doc(collection(db, 'tasks'));
    try {
      const taskData: Record<string, unknown> = {
        title,
        description,
        status: 'pending',
        priority,
        groupId,
        createdBy: user.uid,
        createdAt: serverTimestamp()
      };
      if (assignedTo) {
        taskData['assignedTo'] = assignedTo;
      }
      if (dueDate) {
        taskData['dueDate'] = dueDate;
      }
      await setDoc(newTaskRef, taskData);

      // Send notification to assigned user
      if (assignedTo && assignedTo !== user.uid) {
        await this.createNotification(assignedTo, `Você foi atribuído a uma nova tarefa: ${title}`);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'tasks');
    }
  }

  async updateTaskStatus(task: Task, status: 'pending' | 'in-progress' | 'completed') {
    const taskRef = doc(db, 'tasks', task.id);
    try {
      await updateDoc(taskRef, { status });
      
      const user = this.user();
      if (user && task.createdBy !== user.uid) {
        await this.createNotification(task.createdBy, `O status da tarefa "${task.title}" foi alterado para ${status}.`);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `tasks/${task.id}`);
    }
  }

  async deleteTask(taskId: string) {
    const taskRef = doc(db, 'tasks', taskId);
    try {
      await deleteDoc(taskRef);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `tasks/${taskId}`);
    }
  }
}
