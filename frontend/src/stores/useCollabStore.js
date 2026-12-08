/**
 * Yogatik — Collaboration Store (P3-1)
 * Manages collaboration rooms and messages.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { collabAPI } from '../apiClient';

export const useCollabStore = create(
  persist(
    (set, get) => ({
      // State
      rooms: [],
      activeRoomId: null,
      activeRoomMessages: [],
      isSending: false,

      // Actions
      fetchRooms: async () => {
        try {
          const { rooms } = await collabAPI.listRooms();
          set({ rooms });
        } catch (e) {
          console.warn('Collab store: fetchRooms failed', e.message);
        }
      },

      createRoom: async (body) => {
        try {
          const room = await collabAPI.createRoom(body);
          set((s) => ({ rooms: [...s.rooms, room] }));
          return room;
        } catch (e) {
          throw new Error(`Create room failed: ${e.message}`);
        }
      },

      joinRoom: async (id) => {
        try {
          const room = await collabAPI.joinRoom(id);
          set((s) => ({
            rooms: s.rooms.map((r) => (r.id === id ? room : r)),
            activeRoomId: id,
          }));
          return room;
        } catch (e) {
          throw new Error(`Join room failed: ${e.message}`);
        }
      },

      selectRoom: (id) => set({ activeRoomId: id }),

      fetchMessages: async (roomId) => {
        try {
          const { messages } = await collabAPI.getMessages(roomId);
          set({ activeRoomMessages: messages });
          return messages;
        } catch (e) {
          console.warn('Collab store: fetchMessages failed', e.message);
        }
      },

      sendMessage: async (roomId, text) => {
        set({ isSending: true });
        try {
          const message = await collabAPI.sendMessage(roomId, { text });
          set((s) => ({
            activeRoomMessages: [...s.activeRoomMessages, message],
            isSending: false,
          }));
          return message;
        } catch (e) {
          set({ isSending: false });
          throw new Error(`Send message failed: ${e.message}`);
        }
      },
    }),
    {
      name: 'yogatik-collab-store',
      storage: createJSONStorage(() => localStorage),
    }
  )
);