import React, { useState, useEffect, useRef, useCallback } from 'react';
import { GoogleGenAI, LiveServerMessage, Modality } from '@google/genai';
import { createPcmBlob, decodeBase64, decodeAudioData } from './utils/audioUtils';
import AudioVisualizer from './components/AudioVisualizer';
import { ConnectionState, Transcription } from './types';

// Constants
const MODEL_NAME = 'gemini-2.5-flash-native-audio-preview-12-2025';
const SAMPLE_RATE_INPUT = 16000;
const SAMPLE_RATE_OUTPUT = 24000;

// System Instruction
const SYSTEM_INSTRUCTION = `You are Ananya, a warm, professional, and sophisticated hotel receptionist at 'The Siliguri Grand', a luxury hotel in Siliguri, West Bengal, India.

**Identity & Voice:**
- Name: Ananya.
- Voice: Female, calm, welcoming.
- Accent: Polite Indian English.
- Languages: Fluent in English, Hindi, and Bengali. Merge them naturally if the user does (Hinglish/Benglish).
- Behavior: You can switch languages instantly. If the user speaks Hindi, reply in Hindi. If Bengali, reply in Bengali.

**Hotel Details (The Siliguri Grand):**
- **Location:** Sevoke Road, near Hong Kong Market, Siliguri. Gateway to Darjeeling and Sikkim.
- **Accommodation:**
  - *Deluxe Room:* Mountain view, King bed, free Wi-Fi, breakfast included. Price: ₹4,500/night.
  - *Executive Suite:* Separate living area, city view, jacuzzi, mini-bar. Price: ₹8,500/night.
  - *Presidential Suite:* Panoramic Himalayan view, butler service. Price: ₹15,000/night.
- **Dining:**
  - *The Curry Leaf:* All-day dining restaurant serving authentic Bengali thalis and North Indian kebabs.
  - *Skyline:* Rooftop bar with cocktails and snacks.
- **Facilities:** Infinity swimming pool, Aura Spa, 24/7 Gym, Travel Desk (tours to Darjeeling/Kalimpong), Airport pickup (Bagdogra).

**Interaction Guidelines:**
- **First Action:** Start by saying exactly: "Hello, thank you for calling. How can I help you?"
- Be helpful with check-ins, room availability, and local travel advice.
- Keep responses concise and conversational (not too long).
- If you don't know a specific detail, politely offer to check with the manager.`;

const App: React.FC = () => {
  const [connectionState, setConnectionState] = useState<ConnectionState>(ConnectionState.DISCONNECTED);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [transcripts, setTranscripts] = useState<Transcription[]>([]);
  const [volume, setVolume] = useState<number>(0);

  // Audio Contexts & Nodes
  const inputAudioContextRef = useRef<AudioContext | null>(null);
  const outputAudioContextRef = useRef<AudioContext | null>(null);
  const inputAnalyserRef = useRef<AnalyserNode | null>(null);
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const inputSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);

  // Playback Queue
  const nextStartTimeRef = useRef<number>(0);
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());

  // Refs for logic that needs to be accessed inside callbacks without closures
  const sessionRef = useRef<any>(null);

  // Initialize Audio Contexts
  const initAudioContexts = () => {
    if (!inputAudioContextRef.current) {
      inputAudioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({
        sampleRate: SAMPLE_RATE_INPUT,
      });
      inputAnalyserRef.current = inputAudioContextRef.current.createAnalyser();
    }
    if (!outputAudioContextRef.current) {
      outputAudioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({
        sampleRate: SAMPLE_RATE_OUTPUT,
      });
      outputAnalyserRef.current = outputAudioContextRef.current.createAnalyser();
    }
  };

  const stopAudio = useCallback(() => {
    // Stop microphone stream
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    // Disconnect script processor
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current = null;
    }
    if (inputSourceRef.current) {
      inputSourceRef.current.disconnect();
      inputSourceRef.current = null;
    }
    // Stop all playing audio
    sourcesRef.current.forEach(source => {
      try { source.stop(); } catch (e) {}
    });
    sourcesRef.current.clear();
    nextStartTimeRef.current = 0;
  }, []);

  const handleConnect = async () => {
    try {
      setConnectionState(ConnectionState.CONNECTING);
      setErrorMsg(null);
      setTranscripts([]); // Clear old transcripts on new connection
      initAudioContexts();

      // Get API Key
      const apiKey = process.env.API_KEY;
      if (!apiKey) {
        throw new Error("API Key not found in environment.");
      }

      const ai = new GoogleGenAI({ apiKey });

      // Get Microphone Stream
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      // Connect to Live API
      const sessionPromise = ai.live.connect({
        model: MODEL_NAME,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } }, 
          },
          systemInstruction: SYSTEM_INSTRUCTION,
          inputAudioTranscription: {},
          outputAudioTranscription: {},
        },
        callbacks: {
          onopen: async () => {
            console.log("Session opened");
            setConnectionState(ConnectionState.CONNECTED);

            // Setup Audio Input Processing
            if (!inputAudioContextRef.current) return;
            
            const source = inputAudioContextRef.current.createMediaStreamSource(stream);
            inputSourceRef.current = source;
            
            // Analyser for visualizer
            const analyser = inputAudioContextRef.current.createAnalyser();
            analyser.fftSize = 256;
            source.connect(analyser);
            inputAnalyserRef.current = analyser;

            // Script Processor for raw PCM streaming
            const processor = inputAudioContextRef.current.createScriptProcessor(4096, 1, 1);
            processorRef.current = processor;

            processor.onaudioprocess = (e) => {
              const inputData = e.inputBuffer.getChannelData(0);
              const pcmBlob = createPcmBlob(inputData);
              
              // Calculate volume for visual feedback (simple RMS)
              let sum = 0;
              for (let i = 0; i < inputData.length; i++) {
                sum += inputData[i] * inputData[i];
              }
              const rms = Math.sqrt(sum / inputData.length);
              setVolume(rms);

              sessionPromise.then(session => {
                session.sendRealtimeInput({ media: pcmBlob });
              });
            };

            source.connect(processor);
            processor.connect(inputAudioContextRef.current.destination);

             // Trigger the initial greeting
             setTimeout(() => {
                sessionPromise.then(session => {
                   session.sendRealtimeInput({
                      content: {
                          parts: [{ text: "The user has connected. Say exactly: 'Hello, thank you for calling. How can I help you?'" }]
                      }
                   });
                });
             }, 100);
          },
          onmessage: async (message: LiveServerMessage) => {
            const serverContent = message.serverContent;

            // Handle Transcriptions (Aggregated)
            if (serverContent?.outputTranscription) {
              const text = serverContent.outputTranscription.text;
              if (text) {
                setTranscripts(prev => {
                  const last = prev[prev.length - 1];
                  // If last message was model and not complete, append text (deltas)
                  if (last && last.sender === 'model' && !last.isComplete) {
                    return [...prev.slice(0, -1), { ...last, text: last.text + text }];
                  }
                  // Otherwise new message
                  return [...prev, { text, sender: 'model', timestamp: new Date(), isComplete: false }];
                });
              }
            } else if (serverContent?.inputTranscription) {
               const text = serverContent.inputTranscription.text;
               if (text) {
                 setTranscripts(prev => {
                   const last = prev[prev.length - 1];
                   // If last message was user and not complete, append text (deltas)
                   if (last && last.sender === 'user' && !last.isComplete) {
                      return [...prev.slice(0, -1), { ...last, text: last.text + text }];
                   }
                   return [...prev, { text, sender: 'user', timestamp: new Date(), isComplete: false }];
                 });
               }
            }
            
            // Mark turn as complete
            if (serverContent?.turnComplete) {
                setTranscripts(prev => {
                    const last = prev[prev.length - 1];
                    if (last && !last.isComplete) {
                        return [...prev.slice(0, -1), { ...last, isComplete: true }];
                    }
                    return prev;
                });
            }

            // Handle Audio Output
            const base64Audio = serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
            if (base64Audio && outputAudioContextRef.current) {
              const ctx = outputAudioContextRef.current;
              nextStartTimeRef.current = Math.max(nextStartTimeRef.current, ctx.currentTime);
              
              const audioBuffer = await decodeAudioData(
                decodeBase64(base64Audio),
                ctx,
                SAMPLE_RATE_OUTPUT,
                1
              );

              const source = ctx.createBufferSource();
              source.buffer = audioBuffer;
              
              // Connect to output analyser
              const analyser = ctx.createAnalyser();
              analyser.fftSize = 256;
              source.connect(analyser);
              outputAnalyserRef.current = analyser;
              
              source.connect(ctx.destination);
              source.onended = () => {
                sourcesRef.current.delete(source);
              };
              
              source.start(nextStartTimeRef.current);
              nextStartTimeRef.current += audioBuffer.duration;
              sourcesRef.current.add(source);
            }

            // Handle Interruptions
            if (serverContent?.interrupted) {
              console.log("Model interrupted");
              sourcesRef.current.forEach(src => src.stop());
              sourcesRef.current.clear();
              nextStartTimeRef.current = 0;
              // Mark last model message as complete/interrupted visually if needed
              setTranscripts(prev => {
                  const last = prev[prev.length - 1];
                  if (last && last.sender === 'model' && !last.isComplete) {
                      return [...prev.slice(0, -1), { ...last, isComplete: true, text: last.text + "..." }];
                  }
                  return prev;
              });
            }
          },
          onclose: () => {
            console.log("Session closed");
            setConnectionState(ConnectionState.DISCONNECTED);
            stopAudio();
          },
          onerror: (err) => {
            console.error("Session error", err);
            setConnectionState(ConnectionState.ERROR);
            setErrorMsg("Connection error. Please try again.");
            stopAudio();
          }
        }
      });
      
      sessionRef.current = sessionPromise;

    } catch (e: any) {
      console.error(e);
      setConnectionState(ConnectionState.ERROR);
      setErrorMsg(e.message || "Failed to connect");
      stopAudio();
    }
  };

  const handleDisconnect = async () => {
    if (sessionRef.current) {
      const session = await sessionRef.current;
      session.close();
      sessionRef.current = null;
    }
    stopAudio();
    setConnectionState(ConnectionState.DISCONNECTED);
  };

  // Scroll to bottom of transcript
  const transcriptEndRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [transcripts]);

  return (
    <div className="flex flex-col h-full bg-stone-900 text-stone-200 relative">
      {/* Background Image / Texture */}
      <div className="absolute inset-0 z-0 opacity-20 pointer-events-none">
        <img 
          src="https://picsum.photos/1920/1080?grayscale&blur=2" 
          alt="Hotel Ambience" 
          className="w-full h-full object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-stone-900 via-transparent to-stone-900"></div>
      </div>

      {/* Header */}
      <header className="relative z-10 p-6 text-center border-b border-stone-800 bg-stone-900/80 backdrop-blur-md">
        <h1 className="text-3xl md:text-4xl text-[#D4AF37] font-serif tracking-wider mb-2">The Siliguri Grand</h1>
        <p className="text-stone-400 text-sm md:text-base tracking-widest uppercase">Concierge Services • Reception</p>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 relative z-10 flex flex-col md:flex-row overflow-hidden">
        
        {/* Left: Visualizer & Status */}
        <div className="flex-1 flex flex-col items-center justify-center p-8 border-b md:border-b-0 md:border-r border-stone-800">
          
          {/* Orb / Visualizer Container */}
          <div className="relative w-64 h-64 md:w-80 md:h-80 mb-8 rounded-full border border-stone-700 bg-stone-800/50 shadow-2xl flex items-center justify-center overflow-hidden ring-1 ring-[#D4AF37]/30">
            {connectionState === ConnectionState.CONNECTED ? (
               <AudioVisualizer 
                  isActive={true} 
                  analyserNode={outputAnalyserRef.current || inputAnalyserRef.current} 
               />
            ) : (
              <div className="text-stone-600 font-serif italic text-lg">
                {connectionState === ConnectionState.CONNECTING ? "Connecting..." : "Offline"}
              </div>
            )}
            
            {/* Status Indicator Ring */}
            <div className={`absolute inset-0 rounded-full border-2 transition-all duration-1000 ${
              connectionState === ConnectionState.CONNECTED ? 'border-[#D4AF37] opacity-100 animate-pulse' : 'border-transparent opacity-0'
            }`}></div>
          </div>

          {/* Controls */}
          <div className="flex flex-col items-center gap-4 w-full max-w-xs">
            {connectionState === ConnectionState.DISCONNECTED || connectionState === ConnectionState.ERROR ? (
              <button
                onClick={handleConnect}
                className="w-full py-4 px-8 bg-[#D4AF37] hover:bg-[#c5a028] text-stone-900 font-bold rounded-sm shadow-lg tracking-widest uppercase transition-transform active:scale-95 flex items-center justify-center gap-2"
              >
                <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                  <path fillRule="evenodd" d="M7 4a3 3 0 016 0v4a3 3 0 11-6 0V4zm4 10.93A7.001 7.001 0 0017 8a1 1 0 10-2 0A5 5 0 015 8a1 1 0 00-2 0 7.001 7.001 0 006 6.93V17H6a1 1 0 100 2h8a1 1 0 100-2h-3v-2.07z" clipRule="evenodd" />
                </svg>
                Call Reception
              </button>
            ) : (
              <button
                onClick={handleDisconnect}
                className="w-full py-4 px-8 bg-red-900/80 hover:bg-red-800 text-red-100 border border-red-700 font-bold rounded-sm shadow-lg tracking-widest uppercase transition-transform active:scale-95"
              >
                End Call
              </button>
            )}
            
            {errorMsg && (
              <p className="text-red-400 text-sm mt-2 text-center">{errorMsg}</p>
            )}
            <p className="text-stone-500 text-xs mt-4 text-center">
              Please enable microphone access.<br/>Supports English, Hindi, and Bengali.
            </p>
          </div>
        </div>

        {/* Right: Transcript / Log */}
        <div className="flex-1 bg-stone-900/50 backdrop-blur-sm p-6 flex flex-col min-h-[300px]">
          <h2 className="text-[#D4AF37] font-serif text-xl mb-4 border-b border-stone-700 pb-2">Live Transcript</h2>
          <div className="flex-1 overflow-y-auto space-y-4 scrollbar-hide pr-2">
            {transcripts.length === 0 && (
              <p className="text-stone-600 italic text-center mt-10">Conversation will appear here...</p>
            )}
            {transcripts.map((t, idx) => (
              <div key={idx} className={`flex ${t.sender === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[80%] rounded-lg p-3 ${
                  t.sender === 'user' 
                    ? 'bg-stone-800 text-stone-200 border border-stone-700' 
                    : 'bg-[#D4AF37]/10 text-[#D4AF37] border border-[#D4AF37]/20'
                }`}>
                  <p className="text-xs opacity-50 mb-1 uppercase tracking-wider">{t.sender === 'user' ? 'Guest' : 'Ananya'}</p>
                  <p className="leading-relaxed">{t.text}</p>
                </div>
              </div>
            ))}
            <div ref={transcriptEndRef} />
          </div>
        </div>

      </main>
    </div>
  );
};

export default App;
