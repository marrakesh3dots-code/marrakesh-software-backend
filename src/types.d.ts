import 'express';

export type Actor = {
  id: string; name: string; email: string; roleId: string; roleName: string; permissions: string[]; isSuper: boolean;
  mustChangePassword: boolean; sessionId: string; ip?: string;
};

declare global {
  namespace Express {
    interface Request {
      user: Actor;
      valid: { body: any; query: any; params: any };
      file?: Express.Multer.File;
    }
  }
}
