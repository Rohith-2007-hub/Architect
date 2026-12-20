/**
 * FloorVisibilityController — manages floor selection (`all` | floorIndex),
 * ghosting/hiding other floors, ceiling/roof visibility, furniture visibility,
 * and smooth animated **Exploded Floor View** for G+1 / G+2 houses.
 */

export class FloorVisibilityController {
  constructor(houseBuild) {
    this.house = houseBuild;
    this.selectedFloor = 'all'; // 'all' | 0 | 1 | 2
    this.ghostOthers = false;
    this.showRoof = true;
    this.showFurniture = true;
    this.exploded = false;
    this._explodeCurrent = 0;
    this._explodeTarget = 0;
    this._explodeGapM = 3.2;
    this._clonedGhostMats = new Set();
    this._origMaterials = new WeakMap();
  }

  setSelectedFloor(floorKey) {
    this.selectedFloor = floorKey;
    this._apply();
  }

  setGhostOthers(on) {
    this.ghostOthers = Boolean(on);
    this._apply();
  }

  setShowRoof(on) {
    this.showRoof = Boolean(on);
    this._apply();
  }

  setShowFurniture(on) {
    this.showFurniture = Boolean(on);
    this._apply();
  }

  setExploded(on) {
    this.exploded = Boolean(on) && this.house.floorHandles.length > 1;
    this._explodeTarget = this.exploded ? 1 : 0;
    this._apply();
  }

  _setGroupGhost(group, ghost) {
    group.traverse((child) => {
      if (!child.isMesh) return;
      if (ghost) {
        if (!this._origMaterials.has(child)) {
          this._origMaterials.set(child, child.material);
        }
        const orig = this._origMaterials.get(child);
        if (!Array.isArray(orig) && orig) {
          const cloned = orig.clone();
          cloned.transparent = true;
          cloned.opacity = 0.14;
          cloned.depthWrite = false;
          this._clonedGhostMats.add(cloned);
          child.material = cloned;
          child.castShadow = false;
        }
      } else if (this._origMaterials.has(child)) {
        child.material = this._origMaterials.get(child);
        child.castShadow = true;
      }
    });
  }

  _apply() {
    const isAll = this.selectedFloor === 'all';
    const selIdx = Number(this.selectedFloor);

    for (const fh of this.house.floorHandles) {
      const isSelected = isAll || fh.floorIndex === selIdx;

      if (isSelected) {
        fh.group.visible = true;
        this._setGroupGhost(fh.group, false);
        fh.furnitureGroup.visible = this.showFurniture;
        // When isolating a specific floor, hide its ceiling/roof so user sees inside cleanly!
        const showTopCap = isAll ? this.showRoof : (this.showRoof && this.exploded);
        fh.ceilingGroup.visible = showTopCap;
        fh.roofGroup.visible = showTopCap;
        if (fh.stairTierGroup) {
          fh.stairTierGroup.visible = true;
          this._setGroupGhost(fh.stairTierGroup, false);
        }
      } else if (this.ghostOthers) {
        fh.group.visible = true;
        fh.furnitureGroup.visible = false;
        fh.ceilingGroup.visible = false;
        fh.roofGroup.visible = false;
        this._setGroupGhost(fh.group, true);
        if (fh.stairTierGroup) {
          fh.stairTierGroup.visible = true;
          this._setGroupGhost(fh.stairTierGroup, true);
        }
      } else {
        fh.group.visible = false;
        if (fh.stairTierGroup) fh.stairTierGroup.visible = false;
      }
    }
  }

  update(dtSec = 0.016) {
    if (Math.abs(this._explodeCurrent - this._explodeTarget) < 0.002) {
      this._explodeCurrent = this._explodeTarget;
    } else {
      const speed = Math.min(1, dtSec * 6.5);
      this._explodeCurrent += (this._explodeTarget - this._explodeCurrent) * speed;
    }
    const gap = this._explodeCurrent * this._explodeGapM;
    for (const fh of this.house.floorHandles) {
      fh.group.position.y = fh.floorIndex * gap;
      if (fh.stairTierGroup) {
        fh.stairTierGroup.position.y = fh.floorIndex * gap;
      }
    }
  }

  dispose() {
    // Restore original materials first so scene disposal stays clean
    for (const fh of this.house.floorHandles) {
      this._setGroupGhost(fh.group, false);
      if (fh.stairTierGroup) this._setGroupGhost(fh.stairTierGroup, false);
    }
    for (const m of this._clonedGhostMats) m.dispose();
    this._clonedGhostMats.clear();
  }
}
