package com.aimusic.studio.model;

import com.fasterxml.jackson.annotation.JsonProperty;

public class MasteringSettings {

    @JsonProperty("auto_mix_enabled")
    private boolean autoMixEnabled = true;

    @JsonProperty("limiter_ceiling_db")
    private double limiterCeilingDb = -1.0;

    @JsonProperty("target_lufs")
    private double targetLufs = -14.0;

    @JsonProperty("master_comp_amount")
    private double masterCompAmount = 0.0;

    @JsonProperty("master_stereo_width")
    private double masterStereoWidth = 1.0;

    @JsonProperty("master_warmth")
    private double masterWarmth = 0.0;

    public MasteringSettings() {}

    private static double clampFinite(double value, double min, double max, double fallback) {
        if (!Double.isFinite(value)) return fallback;
        return Math.max(min, Math.min(max, value));
    }

    public boolean isAutoMixEnabled() { return autoMixEnabled; }
    public void setAutoMixEnabled(boolean autoMixEnabled) { this.autoMixEnabled = autoMixEnabled; }

    public double getLimiterCeilingDb() { return limiterCeilingDb; }
    public void setLimiterCeilingDb(double limiterCeilingDb) {
        this.limiterCeilingDb = clampFinite(limiterCeilingDb, -24.0, -1.0, -1.0);
    }

    public double getTargetLufs() { return targetLufs; }
    public void setTargetLufs(double targetLufs) {
        this.targetLufs = clampFinite(targetLufs, -30.0, -5.0, -14.0);
    }

    public double getMasterCompAmount() { return masterCompAmount; }
    public void setMasterCompAmount(double masterCompAmount) {
        this.masterCompAmount = clampFinite(masterCompAmount, 0.0, 1.0, 0.0);
    }

    public double getMasterStereoWidth() { return masterStereoWidth; }
    public void setMasterStereoWidth(double masterStereoWidth) {
        this.masterStereoWidth = clampFinite(masterStereoWidth, 0.5, 2.0, 1.0);
    }

    public double getMasterWarmth() { return masterWarmth; }
    public void setMasterWarmth(double masterWarmth) {
        this.masterWarmth = clampFinite(masterWarmth, 0.0, 1.0, 0.0);
    }
}
