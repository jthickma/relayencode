export class ApiError extends Error {
  constructor(public statusCode: number, public code: string, message: string) {
    super(message)
  }
}

export const missing = () => new ApiError(404, 'NOT_FOUND', 'This item could not be found.')
export const conflict = (message: string) => new ApiError(409, 'CONFLICT', message)
