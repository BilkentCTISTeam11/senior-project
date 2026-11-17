-- P3-2m: entrance, terrace and garden room types, and the ARKit room source (corner-tap outlines). Additive only.
SET LOCAL lock_timeout = '10s';
ALTER TYPE "RoomType" ADD VALUE IF NOT EXISTS 'ENTRANCE';
ALTER TYPE "RoomType" ADD VALUE IF NOT EXISTS 'TERRACE';
ALTER TYPE "RoomType" ADD VALUE IF NOT EXISTS 'GARDEN';
ALTER TYPE "RoomSource" ADD VALUE IF NOT EXISTS 'ARKIT';
