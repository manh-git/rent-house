

import { io, Socket } from 'socket.io-client';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import Cookies from 'js-cookie';
import { jwtDecode } from 'jwt-decode';
import { getUserInfoAPI } from '@/store/authStore';
import { API_BASE_URL } from '@/config/api-base';

const BASE_URL = API_BASE_URL;

// ── SINGLETON ─────────────────────────────────────────────────────────────────
let socket: Socket | null = null;
let connectingPromise: Promise<Socket> | null = null;
let cancelConnection: (() => void) | null = null;


const statusCache = new Map<number, 'online' | 'offline'>();

type StatusListener = (userId: number, status: 'online' | 'offline') => void;
const statusListeners = new Set<StatusListener>();


export const subscribeStatus = (cb: StatusListener): (() => void) => {
  statusListeners.add(cb);
  return () => statusListeners.delete(cb);
};

export const getCachedStatus = (userId: number): 'online' | 'offline' | null =>
  statusCache.get(userId) ?? null;

const handleStatusEvent = (data: { userId: number; status: 'online' | 'offline' }) => {
  statusCache.set(Number(data.userId), data.status);
  statusListeners.forEach((cb) => cb(Number(data.userId), data.status));
};

const getToken = async (): Promise<string | null> => {
  if (Platform.OS === 'web') return Cookies.get('accessToken') ?? null;
  return SecureStore.getItemAsync('accessToken');
};

const needsRefresh = (token: string | null): boolean => {
  if (!token) return true;
  try {
    return (jwtDecode(token).exp ?? 0) * 1000 <= Date.now();
  } catch {
    return true;
  }
};

export const connectSocket = async (): Promise<Socket> => {
  if (socket?.connected) return socket;
  if (connectingPromise) return connectingPromise;

  if (socket) {
    socket.removeAllListeners();
    socket.disconnect();
  }

  const newSocket = io(BASE_URL, {
    autoConnect: false,
    auth: (sendAuth) => {
      void getToken().then((token) => sendAuth({ token }), () => sendAuth({ token: null }));
    },
    transports: ['websocket'],
    reconnection: true,
    reconnectionAttempts: 10,
    reconnectionDelay: 1500,
    timeout: 10000,
  });
  socket = newSocket;
  let retriedAuth = false;

  newSocket.on('user_status_changed', handleStatusEvent);
  newSocket.on('connect', () => {
    retriedAuth = false;
    statusCache.forEach((_, userId) => newSocket.emit('check_user_status', { targetUserId: userId }));
  });

  connectingPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error('Socket connection timed out')), 25000);
    const finish = (error?: Error) => {
      clearTimeout(timeout);
      newSocket.off('connect', onFirstConnect);
      if (socket === newSocket) {
        connectingPromise = null;
        cancelConnection = null;
      }
      if (error) reject(error);
      else resolve(newSocket);
    };
    const onFirstConnect = () => finish();
    newSocket.once('connect', onFirstConnect);
    cancelConnection = () => finish(new Error('Socket connection cancelled'));

    newSocket.on('connect_error', (error: Error) => {
      const authFailure = ['Xác thực thất bại', 'Không có token'].includes(error.message);
      if (!authFailure || retriedAuth) return finish(error);
      retriedAuth = true;
      void getUserInfoAPI().then(() => {
        if (socket === newSocket) newSocket.connect();
      }, () => finish(error));
    });

    void (async () => {
      const token = await getToken();
      if (needsRefresh(token)) {
        await getUserInfoAPI();
      }
      if (socket !== newSocket) return finish(new Error('Socket connection cancelled'));
      newSocket.connect();
    })().catch((error: Error) => finish(error));
  });

  return connectingPromise;
};

export const getSocket = (): Socket | null => socket;

export const disconnectSocket = () => {
  cancelConnection?.();
  if (socket) {
    socket.removeAllListeners();
    socket.disconnect();
    socket = null;
  }
  connectingPromise = null;
  statusCache.clear();
  statusListeners.clear();
};
