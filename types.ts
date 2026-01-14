export interface Transcription {
  text: string;
  sender: 'user' | 'model';
  timestamp: Date;
  isComplete?: boolean;
}

export enum ConnectionState {
  DISCONNECTED = 'DISCONNECTED',
  CONNECTING = 'CONNECTING',
  CONNECTED = 'CONNECTED',
  ERROR = 'ERROR',
}

export interface AudioVisualizerProps {
  stream?: MediaStream;
  isListening: boolean;
  volume: number;
}
