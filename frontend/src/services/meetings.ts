
import { api } from './api'
import type {
  Meeting,
  Transcript,
  Insights,
} from '../types/meeting'

// Get all meetings
export const getMeetings = async (): Promise<Meeting[]> =>
  (await api.get<Meeting[]>('/meetings/')).data

// Get a specific meeting
export const getMeeting = async (
  id: string
): Promise<Meeting> =>
  (await api.get<Meeting>(`/meetings/${id}`)).data

// Create meeting
export interface CreateMeetingPayload {
  title: string
  description?: string
}

export const createMeeting = async (
  payload: CreateMeetingPayload
): Promise<Meeting> =>
  (await api.post<Meeting>('/meetings/', payload)).data

// Save live meeting
export interface SaveLiveMeetingPayload {
  session_id: string
  title: string
  transcript: string
  language?: string | null
}

export const saveLiveMeeting = async (
  payload: SaveLiveMeetingPayload
): Promise<Meeting> =>
  (
    await api.post<Meeting>(
      '/meetings/live/save',
      payload
    )
  ).data

// Update meeting
export interface UpdateMeetingPayload {
  title?: string
  description?: string | null
}

export const updateMeeting = async (
  id: string,
  payload: UpdateMeetingPayload
): Promise<Meeting> =>
  (
    await api.patch<Meeting>(
      `/meetings/${id}`,
      payload
    )
  ).data

// Delete meeting
export const deleteMeeting = async (
  id: string
): Promise<void> => {
  await api.delete(`/meetings/${id}`)
}

// Process uploaded meeting
export const processMeeting = async (
  id: string
): Promise<void> => {
  await api.post(`/meetings/${id}/process`)
}

// Upload meeting recording
export const uploadMeetingFile = async (
  id: string,
  file: File,
  onProgress?: (progress: number) => void
): Promise<void> => {
  const data = new FormData()

  data.append('file', file)

  await api.post(`/meetings/${id}/upload`, data, {
    timeout: 120000,

    onUploadProgress: event => {
      if (event.total) {
        onProgress?.(
          Math.round(
            (event.loaded / event.total) * 100
          )
        )
      }
    },
  })
}

// Get meeting transcript
export const getTranscript = async (
  id: string
): Promise<Transcript> =>
  (
    await api.get<Transcript>(
      `/meetings/${id}/transcript`
    )
  ).data

// Get AI-generated insights
export const getInsights = async (
  id: string
): Promise<Insights> =>
  (
    await api.get<Insights>(
      `/meetings/${id}/insights`
    )
  ).data
