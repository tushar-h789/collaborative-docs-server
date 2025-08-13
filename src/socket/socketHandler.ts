import { Server, Socket } from 'socket.io';
import { prisma } from '../server';

interface DocumentOperation {
  type: 'insert' | 'delete' | 'retain';
  count?: number;
  text?: string;
  position?: number;
}

interface DocumentUpdate {
  documentId: string;
  operations: DocumentOperation[];
  content: string;
  userId: string;
}

interface CursorPosition {
  documentId: string;
  userId: string;
  position: number;
  userName: string;
}

// Track active users in documents
const documentUsers = new Map<string, Set<string>>();
const userSockets = new Map<string, string>(); // userId -> socketId

export const setupSocketHandlers = (io: Server, socket: Socket) => {
  const userId = socket.userId!;
  userSockets.set(userId, socket.id);

  // Join a document room
  socket.on('join-document', async (documentId: string) => {
    try {
      // Verify user has access to document
      const document = await prisma.document.findUnique({
        where: { id: documentId },
        include: {
          owner: {
            select: { id: true, name: true }
          },
          collaborators: {
            include: {
              user: {
                select: { id: true, name: true }
              }
            }
          }
        }
      });

      if (!document) {
        socket.emit('error', { message: 'Document not found' });
        return;
      }

      const hasAccess = document.ownerId === userId || 
        document.collaborators.some(collab => collab.userId === userId) ||
        document.isPublic;

      if (!hasAccess) {
        socket.emit('error', { message: 'Access denied' });
        return;
      }

      // Join the document room
      socket.join(documentId);

      // Track user in document
      if (!documentUsers.has(documentId)) {
        documentUsers.set(documentId, new Set());
      }
      documentUsers.get(documentId)!.add(userId);

      // Get user info
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, name: true }
      });

      // Notify others in the document about new user
      socket.to(documentId).emit('user-joined', {
        userId: userId,
        userName: user?.name || 'Unknown User'
      });

      // Send current active users to the new user
      const activeUserIds = Array.from(documentUsers.get(documentId) || []);
      const activeUsers = await prisma.user.findMany({
        where: { id: { in: activeUserIds } },
        select: { id: true, name: true }
      });

      socket.emit('document-joined', {
        document: {
          id: document.id,
          title: document.title,
          content: document.content
        },
        activeUsers
      });

      console.log(`User ${userId} joined document ${documentId}`);

    } catch (error) {
      console.error('Join document error:', error);
      socket.emit('error', { message: 'Failed to join document' });
    }
  });

  // Leave a document room
  socket.on('leave-document', (documentId: string) => {
    socket.leave(documentId);
    
    // Remove user from document tracking
    if (documentUsers.has(documentId)) {
      documentUsers.get(documentId)!.delete(userId);
      if (documentUsers.get(documentId)!.size === 0) {
        documentUsers.delete(documentId);
      }
    }

    // Notify others about user leaving
    socket.to(documentId).emit('user-left', { userId });
    
    console.log(`User ${userId} left document ${documentId}`);
  });

  // Handle document content updates
  socket.on('document-update', async (data: DocumentUpdate) => {
    try {
      const { documentId, operations, content } = data;

      // Verify user has edit permission
      const document = await prisma.document.findUnique({
        where: { id: documentId },
        include: {
          collaborators: true
        }
      });

      if (!document) {
        socket.emit('error', { message: 'Document not found' });
        return;
      }

      const canEdit = document.ownerId === userId || 
        document.collaborators.some(collab => 
          collab.userId === userId && 
          (collab.role === 'EDITOR' || collab.role === 'ADMIN')
        );

      if (!canEdit) {
        socket.emit('error', { message: 'No edit permission' });
        return;
      }

      // Update document in database
      await prisma.document.update({
        where: { id: documentId },
        data: { 
          content,
          updatedAt: new Date()
        }
      });

      // Broadcast changes to all other users in the document
      socket.to(documentId).emit('document-changed', {
        documentId,
        operations,
        content,
        userId,
        timestamp: new Date().toISOString()
      });

      console.log(`Document ${documentId} updated by user ${userId}`);

    } catch (error) {
      console.error('Document update error:', error);
      socket.emit('error', { message: 'Failed to update document' });
    }
  });

  // Handle cursor position updates
  socket.on('cursor-update', async (data: CursorPosition) => {
    try {
      const { documentId, position } = data;

      // Get user info
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { name: true }
      });

      // Broadcast cursor position to others in the document
      socket.to(documentId).emit('cursor-moved', {
        documentId,
        userId,
        userName: user?.name || 'Unknown User',
        position,
        timestamp: new Date().toISOString()
      });

    } catch (error) {
      console.error('Cursor update error:', error);
    }
  });

  // Handle text selection updates
  socket.on('selection-update', async (data: any) => {
    try {
      const { documentId, selection } = data;

      // Get user info
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { name: true }
      });

      // Broadcast selection to others in the document
      socket.to(documentId).emit('selection-changed', {
        documentId,
        userId,
        userName: user?.name || 'Unknown User',
        selection,
        timestamp: new Date().toISOString()
      });

    } catch (error) {
      console.error('Selection update error:', error);
    }
  });

  // Handle typing indicators
  socket.on('typing-start', async (documentId: string) => {
    try {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { name: true }
      });

      socket.to(documentId).emit('user-typing', {
        userId,
        userName: user?.name || 'Unknown User',
        isTyping: true
      });
    } catch (error) {
      console.error('Typing start error:', error);
    }
  });

  socket.on('typing-stop', async (documentId: string) => {
    try {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { name: true }
      });

      socket.to(documentId).emit('user-typing', {
        userId,
        userName: user?.name || 'Unknown User',
        isTyping: false
      });
    } catch (error) {
      console.error('Typing stop error:', error);
    }
  });

  // Handle disconnection
  socket.on('disconnect', async () => {
    console.log(`User ${userId} disconnected: ${socket.id}`);
    
    // Remove user from all document rooms
    for (const [documentId, users] of documentUsers.entries()) {
      if (users.has(userId)) {
        users.delete(userId);
        
        // Notify others in the document
        socket.to(documentId).emit('user-left', { userId });
        
        // Clean up empty document rooms
        if (users.size === 0) {
          documentUsers.delete(documentId);
        }
      }
    }

    // Remove from user sockets tracking
    userSockets.delete(userId);
  });

  // Handle connection errors
  socket.on('error', (error) => {
    console.error('Socket error:', error);
  });
};