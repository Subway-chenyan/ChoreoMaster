import { useCallback, useEffect, useRef, useState } from 'react';

export type PlaybackRange = { start: number; end: number };

export function useRehearsalPlayback(
  music: Blob | undefined,
  choreographyDuration: number,
  rate = 1,
  loop?: PlaybackRange,
  initialTime = 0
) {
  const audio = useRef<HTMLAudioElement>(null);
  const [source, setSource] = useState('');
  const [time, setTime] = useState(initialTime);
  const [playing, setPlaying] = useState(false);
  const [musicDuration, setMusicDuration] = useState(0);
  const [error, setError] = useState('');
  const [audioFailed, setAudioFailed] = useState(false);
  const request = useRef(0);
  const clock = useRef({ time: 0, at: 0 });
  const duration = Math.max(choreographyDuration, musicDuration, 1);
  const pause = useCallback(() => {
    request.current++;
    audio.current?.pause();
    setPlaying(false);
  }, []);
  useEffect(() => {
    const url = music ? URL.createObjectURL(music) : '';
    setMusicDuration(0);
    setAudioFailed(false);
    setError('');
    setSource(url);
    return () => {
      request.current++;
      if (url) URL.revokeObjectURL(url);
    };
  }, [music]);
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === 'hidden') pause();
    };
    document.addEventListener('visibilitychange', hidden);
    return () => document.removeEventListener('visibilitychange', hidden);
  }, [pause]);
  const seek = (next: number) => {
    pause();
    const value = Math.max(0, Math.min(duration, next));
    setTime(value);
    if (audio.current && !audioFailed) audio.current.currentTime = value / 1000;
  };
  const startPlayback = async (at: number) => {
    const token = ++request.current;
    const next = Math.max(0, Math.min(duration, at));
    const player = audio.current;
    if (player && source && !audioFailed && (!musicDuration || next < musicDuration)) {
      player.playbackRate = rate;
      player.currentTime = next / 1000;
      try {
        await player.play();
      } catch {
        if (token === request.current) {
          setError('音乐无法播放，可再次点击播放，静音查看队形。');
          setAudioFailed(true);
        }
        return;
      }
    }
    // 过期请求不能暂停后续已经开始的新一次播放；seek/exit 已负责暂停旧播放。
    if (token !== request.current) return;
    clock.current = { time: next, at: performance.now() };
    setTime(next);
    setPlaying(true);
  };
  const toggle = async () => {
    if (playing) {
      pause();
      return;
    }
    await startPlayback(
      loop && (time < loop.start || time >= loop.end) ? loop.start : time >= duration - 10 ? 0 : time
    );
  };
  // 从指定时间直接开播（跳过当前队形持场等场景），避免依赖异步的 time state。
  const playFrom = (at: number) => {
    if (playing) {
      pause();
      return;
    }
    return startPlayback(at);
  };
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const now = performance.now();
      const player = audio.current;
      const next =
        player && !player.paused && !player.ended
          ? player.currentTime * 1000
          : clock.current.time + (now - clock.current.at) * rate;
      if (loop && next >= loop.end) {
        if (player && source && !audioFailed && (!musicDuration || loop.start < musicDuration)) {
          player.currentTime = loop.start / 1000;
          const token = request.current;
          if (player.paused)
            void player.play().catch(() => {
              if (request.current === token) {
                pause();
                setError('循环播放失败，请重试。');
              }
            });
        }
        clock.current = { time: loop.start, at: now };
        setTime(loop.start);
        raf = requestAnimationFrame(tick);
        return;
      }
      clock.current = { time: next, at: now };
      setTime(Math.min(next, duration));
      if (next >= duration) {
        pause();
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, duration, pause, rate, loop, source, audioFailed, musicDuration]);
  return {
    audio,
    source,
    time,
    playing,
    duration,
    error,
    pause,
    seek,
    toggle,
    playFrom,
    loaded: () => {
      const seconds = audio.current?.duration;
      if (seconds && Number.isFinite(seconds)) setMusicDuration(seconds * 1000);
    },
    failed: () => {
      pause();
      setAudioFailed(true);
      setError('音乐无法读取，可静音查看队形。');
    },
  };
}
